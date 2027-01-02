# Changelog

Notable changes per release, written for people running Clodex rather than
reading its diffs. Starts here — earlier releases are described only by their
GitHub release notes, which were generated from commit subjects.

Keep `Unreleased` current as work lands. `scripts/release.sh` publishes it
verbatim as the release notes, then stamps it with the version and date and
opens a fresh empty one — so anything missing from it is missing from the
release. Text after `## Unreleased —` becomes the release subtitle. An empty or
absent `Unreleased` falls back to auto-generated commit subjects, so this never
blocks a release.

## Unreleased

## 5.328.13 — 2027-01-02

- Proxy: the bundled wirescope is v0.6.93. The proxy no longer parses an account's whole Claude config file (`.claude.json`) each time it needs the account, which Clodex's regular status check asks of it. It now reads the account from a file once, and again only when the file's modification time, size or inode changes. Before, on a machine where those files had grown to about 40 MB, the proxy was measured blocked for up to 1.6 seconds at a time, about a third of a 40-second window, which stalls every agent's stream, and its memory reached 4.8 GB. The fix takes effect when Clodex is restarted.

## 5.328.12 — 2027-01-02

- `clodexctl deploy node <stack> --fargate` over a stack that already exists now keeps the stack's cluster name, persistence, subnets, security group and public-address setting for every one of those flags that is not typed. Before, it sent the defaults and a fresh detection from the default VPC. A typed flag still wins. A stack that cannot be read, or that does not report one of those values, stops the run before anything changes. A first deploy is unchanged, and the documented defaults of `--persistent` and `--cluster` now apply to a first deploy only. `upgrade node` on a fargate node now stops when the stack does not report its cluster name, persistence, subnets, security group or public-address setting; before, it warned about missing subnets or a missing group and detected them. A flag typed on `upgrade node` supplies a value the stack does not report. The admin exec command still refuses `deploy` of a fargate context, and its message now says that a deploy could create a missing stack on the default VPC.
- `clodexctl undeploy node <ctx> --fargate --wait` counted any failed status read whose text held "does not exist" or "ValidationError" as the stack being deleted, so an AWS login that expired during the wait printed `stack deleted`, removed the saved context and exited 0 while the stack could still exist. Now only the answer that names the stack as missing counts, and any other failure stops the run with that failure and keeps the context. The first read of `undeploy` and `upgrade node` on a fargate node had the same loose test and reported such a failure as a stack that was not found; they now show the failure. A status read that succeeded but held no stack (an empty or unreadable answer) was also counted as deleted; now it stops the run with an error and keeps the context.

## 5.328.11 — 2027-01-02

- On a `--ssh` or `--ssm` deploy or upgrade of a Linux host the installer, once it has made its choice about the wirescope off switch, now also prints that choice as a marker, and `clodexctl deploy node` and `upgrade node` with `-o json` emit it as a `wirescope-off` event whose `state` is `kept`, `asked`, `removal-asked` or `none`. The `clodex-ctl-admin` exec command shows that event as one progress line, so a seat that upgrades a node sees when a host keeps the off switch. This choice marker leaves human output unchanged. After the restart, once the node answers, the installer also reads the environment the node's main process was started with and reports whether it holds `CLODEX_WIRESCOPE=off`, holds the variable with another value, does not hold it, or could not be read by the installer. Human output gains that one line, `-o json` emits it as a `wirescope-off-env` event, and `clodex-ctl-admin` shows it, as a `WARNING:` line when it differs from the choice. It is a report and the run goes on. A macOS host prints neither marker.

## 5.328.10 — 2027-01-01

- An `upgrade` run through the `clodex-ctl-admin` exec command now shows in its progress the `note:` lines that `clodexctl upgrade node` prints in a terminal. On an ssh context that is the list of deploy flags a context does not store and that go back to their defaults on a re-run. Before, the command left those lines out. The upgrade itself is not changed.
- `clodexctl deploy node` and `upgrade node` take `--wirescope`, the typed opposite of `--no-wirescope`. Giving both flags is refused. On a Linux host (ssh or ssm), with this version's installer, a run with neither flag keeps the wirescope off switch the host holds (`clodex.service.d/wirescope.conf`). Before, such a run removed it; the desktop app's deploy dialog and an upgrade through the `clodex-ctl-admin` exec command are such runs. There `--wirescope` removes the switch, `--no-wirescope` writes it, and a `clodexctl` run that completes the installer's `preflight` step names the choice in one line of its output. A `wirescope.conf` that is not the file the installer writes stops the run before the installer's first install step. `upgrade`'s note about flags that go back to their defaults no longer lists `--no-wirescope`. On fargate `--wirescope` sends the stack parameter `DisableWirescope=false`, which before needed `--param`. A docker deploy refuses it, and a helm deploy ignores it and points at the chart value `wirescope.enabled`.

## 5.328.9 — 2027-01-01

- A run with `--branch` over a host that already holds the Clodex source folder (`clodexctl deploy node --ssh` or `--ssm` run again, and `clodexctl upgrade node` on an ssh or ssm context) now asks the repository for a branch of that name only. A value that names something else (a pull request ref, a tag, a commit id, `HEAD`, or a source:destination pair) stops the run at the source step with the reason `git-fetch-failed`, and the source folder and its refs stay as they were. Before, such a run failed as well, except `HEAD`, which passed without updating the folder; but it could first create or move a ref in the source folder, or leave the folder at a tag or a commit. A value that starts with a hyphen is no longer read by `git fetch` as an option. A first install on a host is not changed.

## 5.328.8 — 2027-01-01

- `clodexctl deploy node --fargate` now stops with an error, before it runs any `aws` command, when the full path of the Claude token file (`--token-file`, or the file `CLODEX_CLAUDE_TOKEN_FILE` names) holds a dollar sign. The token file is handed to the `aws` CLI as a `file://` path, and the `aws` CLI expands variables in such a path. The message says to use a file whose full path has no dollar sign. `clodexctl upgrade node` on a fargate context refuses such a file too.

## 5.328.7 — 2027-01-01

- `clodexctl deploy node --ssm`, and `clodexctl upgrade node` on an ssm context, now stop with an error before the install command is sent if the temporary folder's path contains a `$`. The `aws` CLI expands variables in the path of the parameters file; the message tells you to set `TMPDIR` to another folder.

## 5.328.6 — 2027-01-01

- `clodexctl deploy node --ssm`, and `clodexctl upgrade node` on an ssm context, no longer pass the install script, which holds the node's new wire token, to the local `aws` process as an argument: it goes in a file of mode 0600 in a new temporary folder, removed when the send step ends. The token is still in the account's SSM command history, as before. `--dry-run` shows `file://<parameters-file>` in its send-command line.

## 5.328.5 — 2027-01-01

- `clodexctl undeploy node` for a docker node now refuses a docker host whose ssh destination begins with a hyphen, whether it was typed as `--host` or comes from the context's record, and runs no docker command; the context is left as it is. Before, that value was handed to docker as `DOCKER_HOST`.
- `clodexctl upgrade node` on a helm context over kubectl, or a fargate context over ssm, whose saved token the node refuses now reads the node's token with the cluster or cloud login before its checks, so it reports a no-op, refuses an implicit downgrade and stops for running suite jobs as it does with a working token. Before, it skipped those checks and upgraded. A run that stops at a check leaves the saved context as it was.
- `clodexctl deploy node --docker --force` over a saved context that records the same container, on the same destination and port, now keeps the wire token that context held; before, the context was rewritten without it and you had to add the token again. A context for another destination, port, container or deploy flavor, or one that also names another transport, is still written without a token, and a held token is not kept when the run's `--env-file` supplies a different `CLODEX_REMOTE_TOKEN`. The run does not check that the node accepts the kept token.

## 5.328.4 — 2027-01-01

- Clodex no longer starts ssh with a peer destination that begins with a hyphen. A test or deploy request for one gets that reason back (the Peers dialog already refused a typed one), and a saved peer with such a destination shows its tunnel as down with that reason. Takes effect when the app is restarted.
- A peer whose tunnel fails before its command starts (no local port is free, or Clodex refuses its destination) now shows its tunnel as down with the reason in its row at once. Before, the row showed that only after the window was reloaded. Takes effect when the app is restarted.
- A peer address typed with an upper-case scheme, such as `HTTPS://host`, is now kept when the peers are saved; before, the Peers dialog accepted it and the row was left out on save with no message. Import from clodexctl accepts such an address too, and now skips an ssh context whose destination begins with a hyphen and shows the reason, where before it offered to add it. Takes effect when the app is restarted.

## 5.328.3 — 2027-01-01

- `clodexctl create node` now refuses a `--kubectl` or `--gcloud-iap` value that begins with a hyphen and saves nothing. A context that already holds such a value is refused the same way when clodexctl connects through it and no kubectl or gcloud process is started with it (before, that tool read the value as one of its own options). The desktop app no longer keeps such a kubectl or gcloud block when it saves its peers. `deploy node --docker` now refuses an `--image` that begins with a hyphen before it runs any docker command.
- The Peers dialog, in the desktop app and on the web page, now refuses a destination that begins with a hyphen, whether bare or after `k8s:` or `ssm:`, and says so in the row. Before, a `k8s:` one was accepted and the row was left out when the peers were saved, with no message.
- `clodexctl create node --ssh` now refuses a destination that begins with a hyphen and saves nothing. A context that already holds one is refused when clodexctl connects through it, and no ssh process is started with that value (before, ssh read it as one of its own options). `deploy node --ssh` refused it already.

## 5.328.2 — 2027-01-01

- Fixed: `upgrade node` and `patch node --read-wire-token`, on a helm context whose record of the deployment lacks the release, the namespace or the kube context, filled a missing field with the context's name as the release, the namespace `clodex` or no kube context (for `upgrade`, its `--namespace` and `--kube-context` flags came first); they now take it from the context's own kubectl transport, and a flag fills only what the record and the transport both lack. `undeploy node` had the same fault, asking for a release named like the context in the namespace `clodex` and removing contexts by the same reading; it now takes a missing field from the context's own kubectl transport, its `--namespace` and `--kube-context` flags still come first, and a context with such a short record that points at the removed release is now removed with it.
- Fixed: `upgrade node` on a helm context now stops before any helm command when the context's release or namespace is one helm does not accept, for instance one that begins with a hyphen. `upgrade node --tag` now refuses a value that is not an image tag, on helm and fargate; before, a comma in it reached helm as a second setting. `--image` on the helm flavor now refuses a comma, a backslash, a brace or white space.

## 5.328.1 — 2027-01-01

- **A session made in the New Session dialog now starts at wire stripping level 1**, in both modes, in the desktop app and the node's web page (since 5.326.0 it started Off). Level 1 removes from each forwarded request the thinking of completed turns; inside the running turn it keeps only the thinking the last assistant message holds, and none when that message has no thinking block. The local transcript is not changed. Off and level 2 can still be chosen in the dialog and per session. A session that exists keeps its level, a session made from a template takes the template's level (the shipped templates set none), and the dialog still starts Off when adopting a session is what opens it; a session picked with Find… inside an open dialog keeps the level shown there. Why: on one installation's traffic over 7 days, the kept thinking blocks were still accepted by the API, and cost per request at level 1 was lower on long Fable 5.2 sessions and higher on Opus 5.6 sessions; the effect on answer quality was not measured. This start level is a trial and may change again.

## 5.328.0 — 2027-01-01

- **clodexctl: `patch node <name> --read-wire-token` now also works for a helm context and a fargate context.** It reads the wire token that the release's secret or the stack's secret holds, checks the node without it and with it, and saves it in the context only when both checks pass. Before, only `upgrade node` put a lost token back for these two.
- **Through the admin exec command (`clodex-ctl-admin`), a helm `deploy` or `upgrade` and a fargate `upgrade` no longer write a wire token into the saved context.** Before, each such run saved the deployment's token there, also into a context that held none. The context now keeps the token it held for that deployment, or none. A run on a context whose token the node does not accept ends with "owner enrollment required", and an `upgrade` whose first call to the node is refused that way stops before any change. The owner then runs `clodexctl patch node <name> --read-wire-token` from a terminal. Runs typed in a terminal are unchanged. After a run through this command that ends with "owner enrollment required" (a helm `deploy` or `upgrade`, a fargate `upgrade`) the host writes one note with that command to the operator's inbox, as it already did for ssh, and asks for an OS notification in the desktop app; a headless host only logs it. The line the seat gets no longer says that the context held no token when it holds one the node refused.

## 5.327.0 — 2027-01-01

- **The admin exec command now refuses `deploy` and `upgrade` for a context whose deploy flavor is ssm.** An ssm deploy makes a new wire token for the node on every run, so this command does not run one. `restart` still works, and `clodexctl deploy node … --ssm` and `clodexctl upgrade node` from a terminal are unchanged.
- A row of the inbox, workspaces or reminders file that is not an object (for example `null`) is now skipped when the file is read. Before, a `null` row in the inbox file made every new inbox note fail and broke the unread count, one in the workspaces file stopped the desktop app from opening its window at startup, and one in the reminders file stopped Clodex from starting.
- **The admin exec command (`clodex-ctl-admin`) no longer takes flags that choose what a node runs or how it is set up.** On `deploy` and `upgrade` it refuses `--image`, `--branch`, `--tag`, `--subnets`, `--security-group`, `--assign-public-ip`, `--persistent`, `--use-bedrock` and `--no-wirescope`. `--set` accepts only `resources.requests.cpu`, `resources.requests.memory`, `resources.limits.cpu` and `resources.limits.memory`, read by helm only. `--param` accepts only `Cpu` and `Memory`, on `upgrade`, read by fargate only. Both take one pair per flag. The command refuses `deploy` of a fargate node, because it would set the node's network again from the default VPC; `upgrade` runs. An ssh run installs branch `master`; a docker `deploy`, and a helm or fargate `upgrade`, install the tag or image clodexctl selects by itself; a helm `deploy` installs the packaged chart's image unless the release's own values set one. A helm `upgrade` keeps an image repository set earlier. `clodexctl` from a terminal is unchanged.

## 5.326.1 — 2027-01-01

- **clodexctl: the command `deploy node <name> --ssh` and an `upgrade` over ssh print for reading a node's wire token now works for a context name that begins with `-`.** It is printed as `clodexctl patch node --read-wire-token -- <name>`. The old form put the name first, so `-h` showed help, `-o` was refused as an unknown output format and `--force` was refused by `patch node`.
- **`deploy node --ssh -o json`, and an `upgrade` over ssh with `-o json`, now emit `enrollment-required` for the run's own context when the install made a new wire token and the run then fails, too.** It is sent once when the saved context for this destination and port holds no token at the end of the run. A `deploy` or `upgrade` run through the admin exec command records it like that of a finished run, so the inbox note follows whatever the exit code. The run's result and the inbox note no longer say the node was installed: they say that the saved context holds no wire token and that access with a token was not confirmed.

## 5.326.0 — 2027-01-01

- **clodexctl: `deploy node` and `upgrade` now read the installer's output to its end before they decide.** Before, the last lines of that output could be missed when ssh ended, for example the line that reports a new wire token, and the run then decided without them. `undeploy node --docker` likewise reads the output of its docker calls to the end before it uses it.
- **The admin exec command refuses to `deploy` an ssh context whose saved record has no ssh destination beside its deploy host, or a port that is not written as a plain number.** Before, an agent's run of such a record counted as a first deploy and could read the node's new wire token into the context. Such a record comes from a hand edit. An ssh deploy started through the admin exec command now never reads a wire token into a context, also when the context is deleted or changed after the check.
- **Through the admin exec command, an ssh `deploy` or `upgrade` that leaves a node with a gated wire installed while the saved context holds no wire token now ends with a result that says `installed; owner enrollment required` and that another run cannot read the token.** Before, the result said only `exit 4 (failed)` or `exit 0 (ok)`. The run record keeps the fact.
- **The admin exec command refuses a context name that begins with `-`.** Before, an `upgrade` of such a name could act on the current context.
- A session made in the New Session dialog now starts with wire stripping Off in both modes (before, both started at level 2), and the three shipped lead templates no longer set a level (before, they set 2). A session that exists keeps its level, and levels 1 and 2 can still be chosen per session. On upgrade a library copy of a lead template is replaced only when Clodex recorded writing it and the file is unchanged since; any other copy that differs from the shipped file, an edited one included, is left, and a team's own template copy is not changed. Why: the model vendor documents that on Fable 5.x, Mythos 5.x, Opus 5.5 and 5.6, Sonnet 5.5 and 5.6 and Haiku 5.5, thinking sent back stays in context and is billed as input, and the model builds on it, so a removed block is input the model would have read. Measured on one installation's traffic over 7 days: at level 1 the kept thinking blocks were still accepted by the API; at level 2, of 70 thinking blocks after a rewrite that could be tested, 68 were not billed (the API left them out), and cost per request with the strip on was lower on long Fable 5.2 sessions and higher on Opus 5.6 sessions; the effect on answer quality was not measured.
- **When an ssh `deploy` or `upgrade` through the admin exec command leaves a node with a gated wire installed while the saved context holds no wire token, the operator now gets a note in the inbox and, in the desktop app, an OS notification.** The note gives the run number, the seat that asked, the context name and the command to run from a terminal. There is one note per run, and it is still written when the app restarted in between. Nothing is written when, by the time of the note, the context was removed, names another destination or holds a token.

## 5.325.1 — 2027-01-01

- **clodexctl: `deploy node --ssh` messages name the right cause and the right context.** A failed login over the pinned ssh host key now names its possible causes, and mentions `--ssh-opt` only when such options were given. A context name that belongs to another ssh destination or port is no longer offered as the way to reach the node just deployed. When the check after the install finds that the node answered a call without a token, the message no longer advises a second run or a token read. A context name in the contexts file that is not a valid name prints as `<name>` inside a command to paste.
- **clodexctl: a failed ssh call has its own message, and `describe node` shows a held ssh host key pin.** When ssh itself fails while `patch node <name> --read-wire-token` reads the token, the message now says so (`ssh-failed`), names the possible causes and exits 3, instead of calling the token file missing or malformed; `deploy node --ssh` prints the same reason. `describe node` prints the key type and the fingerprint of the pin a context holds. `clodexctl help patch` has an example of `patch node`, and in a terminal the messages for `patch` without a resource, or with one it does not support, list `node` too.
- **clodexctl: `deploy node --docker --host` says when the wire was not checked, and warns when it cannot tell whether a pin is held.** When the ssh host key pin of the context cannot be used, the line now reads `container started, but the wire was not checked`, not that the wire did not answer. With `--no-ctx` and a contexts file that cannot be used, the command now warns that it cannot tell whether a saved context holds an ssh host key pin for the destination, and that the check of the node after the start goes over an ssh call that is not pinned.
- **clodexctl: `deploy node --ssh` no longer leaves advice standing that cannot work.** When a deploy removes the old wire token from contexts under other names and then finds that the node answers a call without a token, it now says that the token cannot be read into them while the wire has no gate. The warning that a saved web page address is out of date now prints only for a context of the same ssh destination and port, so it no longer suggests `--force` over the context of another node. When a context holds an ssh host key pin and the given `--ssh-opt` values lead to another host, user or port, the refusal now says that ssh would reach a destination other than the pinned one and that nothing was installed, and what helps: give that destination its own name in the ssh configuration and deploy to it without those values. The first and the last of these apply to `upgrade` too. When the old token cannot be removed from the run's own context alone and the installer found no gate, the message no longer tells you to read the new one, in `upgrade` too. In a `deploy node --ssh` that enrolls with a held pin, when that pin cannot be used for the login before the install, or that login does not finish, the message no longer blames your `--ssh-opt` values or offers `--wire-gate node-only`.
- **clodexctl: `deploy node --ssh` stops when it cannot look into the service's unit folder, or cannot write the drop-in for a wire token.** On a Linux host the installer now stops with a named reason, before it makes a wire token, when the unit folder is missing, is not a folder or cannot be searched, or when its drop-in folder exists but is not a folder it can search (a link that leads nowhere it can reach counts). A run that would make, replace or start using a token file now also stops first when that drop-in folder is not writable, or is absent and the unit folder is not writable.

## 5.325.0 — 2027-01-01

- **clodexctl: `deploy node --ssh` takes `--wire-gate enroll|node-only|open`.** With `node-only` a fresh Linux node makes a wire token before its first start: a process of another OS account on that host is then refused by the node's wire, while processes of the node's own account can read the token file. This client reads and saves no token, checks only that a call without one is refused, and says where the token is on the node. `open` records your choice to run the node's wire without a token: every local account on that host can use it. With `enroll` this client also gets the token: it pins the host's ssh key before anything is installed, then installs, reads the token back and checks it over the same ssh host key and configured destination, and saves token and pin in the context. It stops before the install when the key cannot be pinned (for example with a jump host), and it needs a context it may write. A node that already had an installation gets no token read. When the node reports a new token, every saved context for that ssh destination and port that held an older one loses it, whatever its name, and is told how to read the new one (`clodexctl patch node <name> --read-wire-token`); a context left without a token for a gated node is told the same. A macOS host makes no token. Without the flag, a first deploy works as `enroll`, so fresh Linux ssh deployments through clodexctl are gated by default and this client holds the token and the pin afterwards. A first deploy is one under a context name that is new, or one whose `--force` replaces a context for another ssh destination or port. It stops before the install when the key cannot be pinned, and names `--wire-gate node-only` and `--wire-gate open` as the two ways to go on. Every other run without the flag, and every `upgrade`, reads no token: a Linux host that has no installation still makes its wire token, and a run that finds a node with a token this client does not hold checks only that a call without a token is refused, saves the context without a token and names the read command, so a first run that stopped after the token was made is finished by running the same command again. An installation that already exists is left as it is, with or without a token. A run that leaves the context it was started for without a token for the node's gated wire ends with exit code 4 and `installed; owner enrollment required`, followed by the read command, when that context was there before the run for the same ssh destination and port and the node made a new token in that run or the run had no `--wire-gate`; an `upgrade` over ssh of such a context ends the same way. Other ways to deploy (the desktop app's deploy dialog, SSM, docker, helm, fargate) are unchanged.
- **clodexctl: `patch node <name> --read-wire-token` reads an ssh node's wire token back into its context.** For a node that made its own token, or after the token was changed on the node. It first pins the ssh host key (the line it prints names the key), reads the token over that pinned call, checks that the node refuses a call without the token and answers one with it, and only then saves token and pin. From then on every ssh call of that context goes to the same ssh host key and configured destination, or is not made. A context that already holds a pin keeps it, and a changed host key stops the read. ssh setups that cannot be pinned (a host certificate, a jump host or proxy command, `KnownHostsCommand`, DNS host keys, host key checking switched off) are refused and nothing is read.

## 5.324.0 — 2026-12-31

- clodexctl: the ssh forward to a node's wire now ends in a private socket file on this machine instead of a local port. Before, another process on this machine that took the port first received the request, and with it the node's wire token. A request is no longer sent once the forward's ssh has ended. Cloud contexts (ssm, kubectl, gcloud, az) still use a local port.
- Assistant: a stored client token for a peer is now sent only to that peer's current tunnel address. Before, after the peer's tunnel restarted, the Assistant's event stream kept retrying the old local port with the token, so a local process that took that port would have received it.
- Peers: while a peer's tunnel is down, Clodex sends nothing for that peer. Before, its requests kept going to a placeholder address on this machine (`127.0.0.1`, port 1) and carried the peer's wire token, so a local process listening there would have received it.
- clodexctl: `upgrade node` and `deploy node --ssh` now work with an ssh node whose wire has a token. Before, an upgrade of such a node ran the installer and then failed its own check, because the check sent no token; when the check did pass, the token was dropped from the saved context. Now the check sends the token of the saved context and the rewritten context keeps it, when that context has the same ssh destination and wire port as the run. For another destination or port no token is sent, and a rewrite drops it. When the node refuses the check, the message says whether it refused the saved token or the context holds none. The check now also uses the `--ssh-opt` values of the run.
- A wire token setting that is present but empty now stops the peer wire from serving and says so at start; before, the wire ran with no token. A docker deploy now refuses an env file that sets `CLODEX_REMOTE_TOKEN` to an empty value, with no `CLODEX_REMOTE_TOKEN_FILE` line, before it starts the container.
- clodexctl: in a node's own shell, with no context named and nothing pointing it at another data folder, host or port, clodexctl now finds the node's wire token file by itself, so the user who owns that file can connect to their own node without passing a token. Inside a seat or a terminal tab of the app it does not read the file; there, use a context that holds the token.

## 5.323.0 — 2026-12-31

- **Docs: who can reach a node's web page.** docs/how-to.md now has a table per install type. A page bound to loopback with no token is open to every process on that machine, under any account, and whoever opens it gets a terminal into every seat: loopback is not a login. Existing installs on a Linux host and the stock compose file are set up that way. The section also says how to set a token and what a token costs in use.
- **A node's web page can listen on a socket file instead of a port.** Start a headless node with `CLODEX_WEB_SOCKET` set to an absolute path that ends in `.sock`, and the page listens only there, in a folder that only the node's user can enter. Another account on the same machine can no longer open the page the way it can open a loopback port; processes of the node's own user still can. No port is opened in this mode, whatever goes wrong. `clodexctl deploy --ssh` sets a fresh Linux host install up this way. An existing node keeps its port until you deploy or upgrade it with `--web-page socket`; `--web-page port` goes back. The desktop's open control reaches such a page through its ssh tunnel with no token; by hand it is `ssh -N -L 127.0.0.1:<local port>:<socket path> <host>`. This covers the web page only: on an ssh install the node's peer wire still listens on a loopback port with no token, as before.

## 5.322.0 — 2026-12-31
- **Team check: is the installed Claude CLI the measured one.** For a role whose template protects paths (`protectCredentials`) and runs Claude Code, the Roles popover's check now says whether the Claude CLI on this machine is the one the file sandbox was measured with: `sandbox measurement: matches (Claude CLI <version>, measured <date>)` or `not verified (<reasons>)`. "Not verified" does not switch the sandbox off. It says that what the sandbox denies is not known to hold for this machine's Claude CLI: the measurement was made on macOS with one CLI executable, and this machine's differs from it, could not be found, or the release went out without a matching measurement. A collapsed role row is marked only when the check reports something other than a match. The comparison covers the `claude` on the host's PATH.

## 5.321.0 — 2026-12-31
- clodexctl: a Docker node made with `clodexctl deploy node --docker` now keeps its teams, boards, messages, memory, logins and checkouts on named volumes, as the Helm chart does; before, only the settings folder was on a volume and the rest went with the container when it was replaced for an upgrade. `undeploy` deletes those volumes with the node unless `--keep-data` is given, and for a container deployed by an older version it names the folders that exist only inside the container and how to copy them out; with `--keep-data` it stops there unless `--drop-unmounted` is given.
- **Sandbox** — where seats keep their task files in the work folder, the measured macOS sandbox now denies a role with a protect list direct write access to Clodex's whole data folder, the board and the ticket loop's files included: by the seat's shell, by its Edit and Write tools, and by an exec command that runs seat code. The work folder stays writable; a task folder from before the move can still be read. A running seat's shell and its Edit and Write tools get the new rules at the seat's next launch. Roles without a protect list, exec commands whose definition lacks `runsSeatCode`, every seat and exec command on a Linux host, and seats inside a sandbox box get none of it. A ticket for a role with a protect list whose working folder lies inside the data folder is refused at start, with the reason. Measured with Claude Code CLI 2.1.358 through its Bash, Write and Edit tools and an exec command's wrapper: in the CLI's default permission mode with a subscription login, and in the mode protected seats are launched in (`--dangerously-skip-permissions`) with the real CLI driven by fixed local test responses and a made-up key, with the same result on every row. Not measured: a real login in the seats' mode, and what a project's own settings file can change. A hook installed in the project before a seat starts runs outside these rules. A newer CLI version is not covered until it is measured again.
- **Peering** — a Mac with no fixed host name now takes its wire name from its local host name, so a laptop keeps one name when it moves to another network. Before, the name followed the network and could become an address; dms sent to the old name then waited unseen and a team's test runner named by it read as not attached. `CLODEX_LABEL` still wins, and a host whose name is address-shaped says so in its log. A Mac whose name carried a network suffix gets the shorter name at its first start after the upgrade; two Macs with the same local host name need `CLODEX_LABEL` on one of them.
- clodexctl: `deploy node --docker` with no wire token now stops as soon as the node refuses to serve its wire and prints the two commands that fix it. Before, it waited 60 seconds and reported only that the wire did not answer, while the README said that form works. The docs now say that the env-file must be given again when a Docker node is deployed anew after `undeploy --keep-data`.
- **Messaging** — a dm to a peer label that no attached node carries now is still queued, and its sender is now told so at once: queued for that label, when the label was last seen, that it may be delivered when the label reconnects, and not to send it again. Before, such a dm waited with no word to the sender and no line in the host log. A dm readback that finds nothing under a label now names the other labels the seat has rows under for that seat name.
- **Records**: a record's `node:` line now carries the name the node has on the wire. On a Mac with no fixed host name it was the host name, which on some networks is an address. An address is recorded as `unnamed`.
- **Teams**: when a stream seat on a team fails three turns in a row, its lead gets one notice naming the seat, when the failures began and the class of the error. If the lead is the failing seat or is not running, the note goes to the operator's inbox. Before, only the node's log and the roster showed it. Nothing is restarted or cleared.
- **Teams**: `[agent:team fresh <seat>]` lets a lead restart a standing stream seat of its own team with a new conversation at once. It is refused for a seat that holds a ticket, is in a turn, waits on a permission dialog or runs an exec command. The notice about a seat's failed turns now wakes an idle lead.

## 5.320.0 — 2026-12-30
- **Teams** — the board's ticket detail now shows the review rounds and the merge text of a report ticket that was filed without a task folder.
- **Teams** — seats now keep their task files in a work folder beside Clodex's data folder (for the default data folder that is `~/.clodex-work`); the ticket loop's own files stay in the data folder. Clodex moves no file: what a seat wrote before stays where it was, and a ticket whose earlier files are in the old folder is told both places. Inside a container made from the published image nothing changes.

## 5.319.0 — 2026-12-30
- **Tests**: a sandboxed seat's failed test run keeps its full log also when the run is re-executed from the seat's own tree; that log is under `test-failures-seat` in the projects folder.

- **Teams**: the team check now warns when a team's own copy of an exec command definition lacks the `runsSeatCode` key that the stock definition has. Without the key, a sandboxed seat's command of that name runs outside the seat's file sandbox.

- **Sandbox**: on macOS the sandbox around a seat's exec commands is stricter: it now denies direct writes to Clodex's data folder except `projects`, and denies moving or replacing a folder that holds a protected file.

- **Sandbox**: on macOS the sandbox around a seat's exec commands now also denies a direct mount of a disk image and the move of a read-protected folder, and its rules are built correctly when a folder on the way has `[`, `*` or `?` in its name.

- **Sessions** — a seat that compacts itself with a continuation text now gets that text even when the compact takes longer than five minutes. Before, the text was dropped and the seat stayed idle until someone wrote to it.
- **Teams** — before the ticket loop runs a ticket's tests or merges its branch, it now checks the ticket's folder, branch and reviewed commit against git, and its staging branch against the team's settings. When they disagree nothing runs and the lead is told.
- **Sandbox** — the seat sandbox now also denies writes to Clodex's own records inside the project's git folder (merge holds and merge candidates).
- **Teams** — the ticket loop no longer writes its own ticket files (diffs, verdicts, cost records) through a symbolic link or into a file that has a second hard link, and it reads a report ticket's files the same careful way. A file it refuses is named to the reviewer.
- **Teams** — when a hand closes a ticket again after a REWORK verdict without changing anything, the loop no longer starts another reviewer. The lead is told, with the verdict that still stands, and can send it back, cancel it or force one review with `task retry`.
- **Teams** — the ticket board is no longer written through a symbolic link or into a file that has a second hard link.
- **Sandbox** — what the sandbox lines in this release cover: the sandbox denies direct access to the named paths, and it is not a containment of a seat. It applies to seats whose template lists paths to protect. A seat that is already running gets new rules for its own shell at its next start. Roles without a protect list, exec commands whose definition lacks `runsSeatCode`, exec commands on Linux, and seats inside a sandbox box get none of it.

## 5.318.0 — 2026-12-29

- **Assistant**: it can put a short question of its own to a team's lead when your question needs something only the lead knows. Off by default: Assistant settings ▸ Ask leads by itself has Off, Dry and On and a tick per team, on the desktop app only. The lead sees it marked as the Assistant's question, never as yours, and there is a daily limit per team. The same place shows how many were asked and answered; if too few of the first 20 are answered in time, Clodex sets it back to Dry by itself and tells you.
- **Tests**: a sandboxed seat's test runs are recorded again. Since the seat sandbox they were silently lost. They now go to `suite-runs-seat.jsonl` in the projects folder, apart from the ledger the ticket loop reads.

## 5.317.0 — 2026-12-29

- **Teams**: `[agent:team runner off]` no longer deletes a team's runner settings. It parks them in team.json. Naming the same runner again brings them back with delegation off (`[agent:team runner <name> restore]` for a runner that dials in). Naming a different runner while settings are parked is refused and says why, and `[agent:team runner drop]` deletes the parked settings.
- **Monitor**: when a `clodex-monitor` command ends, the processes it left in the background end with it. Before, a test file cut off inside such a command could run on for days. A process that must outlive the command has to start in its own session.

## 5.316.0 — 2026-12-29

- **Teams**: a damaged `box.json` is no longer overwritten by the next `[agent:team box set]`, `init` or `clear`; it is kept beside the new one under a `.corrupt-` name, and `[agent:team box show]` says that it is damaged.
- **Teams**: a team whose packages sit in a subfolder keeps them in its merge test checkouts after `[agent:team runner off]`, and can list such folders in team.json as `linkPaths` without having a runner. The reply to `off` now names the hand-written settings it removed.
- **Teams**: a merge test already under way follows a runner setting changed meanwhile. A runner whose gate was turned off, or that was removed, is not asked again, and a run on this host uses the current settings and link folders. Two notices about a merge test that moved to this host now say what happened.

## 5.315.0 — 2026-12-28

- **Accounts**: after an early weekly reset, running into the same limit a second time is announced again instead of staying silent.
- **Templates**: a team's or the library's template opened in the file tab, in a diff, from a linked node or by the Assistant no longer shows the password of its proxy address; saving the shown text keeps the password.
- **Accounts**: the use of a probe is counted on the account of the seat that started it; it was counted on the default login, so that login's meter could show another subscription's use.
- **Headless**: `--startable` now lists the sessions a start would restore from the backup when the session list was moved aside after damage, instead of listing none.

## 5.314.0 — 2026-12-28

- **Accounts**: every account row in Preferences ▸ Accounts shows its label again; with several controls on a row the label was squeezed away. A registered account's plan and e-mail can now be changed in place with Edit, without removing and adding the account again.
- **Accounts**: a subscription's Fable meter stays known across the weekly reset, and when another login of the same subscription was the last to run Fable. After an early reset, a lead is no longer told twice about one limit in later weeks.

## 5.313.0 — 2026-12-28

- **Accounts**: a usage warning for a login without an account label now calls it a login that is not a registered account. Saving the shadow pool while the accounts list cannot be read is refused rather than saving a shorter pool.
- **Accounts**: a subscription's Fable meter stays known while only other models are running on it. Before, it disappeared from Preferences ▸ Accounts after each reply from another model. A usage warning also comes again when a meter was reset early and climbs a second time.

## 5.312.0 — 2026-12-28
- **Accounts**: Preferences ▸ Accounts lists each subscription once, also when two logins belong to it, with its weekly meters, when each resets, how old the reading is and the seats running on it. A reading from before the last reset is shown as unknown rather than as a number.
- **Accounts**: after a login is moved to another subscription, the usage warnings start again for the new one.
- **Accounts**: a usage warning for a login that has no account label no longer shows an internal id.
- **Accounts**: a shadow mode in Preferences ▸ Accounts. With it, Clodex records for each ticket seat which login of your pool it would have chosen from the weekly meters, and shows how often that differs from the login the seat got. It does not change any login yet.

## 5.311.0 — 2026-12-27
- **Sessions**: when the saved session list is found damaged, it is restored from its last backup, and a note in your inbox says what happened: restored, could not be saved back, lost, or waiting because the backup could not be read just then. While it waits nothing is saved over the backup, and the restore is tried again, also after a restart. After a restore, sessions created since the backup may be missing and removed ones may be back and running: check them before you continue. The app log holds the same lines.
- **Teams**: gathering a team's templates no longer replaces a team template file that exists but cannot be read with the library's version.
- **Assistant**: Members no longer goes on saying the Assistant acts over a connection after the other machine has started refusing its token, and permission request numbers no longer restart at 1 when the state file is damaged after a quiet week.
- **Plugins**: the file view of a plugin's template no longer shows the credentials of its proxy address to a linked node's page.
- **Teams**: gathering a team's files no longer replaces a team prompt or exec file that exists but cannot be read, or one that is a link to a missing place.
- **Assistant**: when it reads a plugin's template file in a seat's folder, the credentials of the template's proxy address are no longer in what it reads.
- **Teams**: when the ticket board file cannot be read for a moment, the loop now waits and tries again. Before, one failed read could stop a running test-box job, drop a spec that was still owed, or treat a ticket in review as gone.

## 5.310.0 — 2026-12-27
- **Templates**: a seat template whose file is damaged is no longer saved over. The save is refused and names the file, so the template's restrictions (credential protection, disabled tools) cannot be lost by a save from a form or from a lead's `team template-save`.
- **Web page**: the skills, agents, prompts and templates of a plugin in your own plugins folder can now be edited from a node's web page, as on the desktop. A fetched or built-in plugin stays read-only, and a plugin's code and manifest cannot be written this way. On every surface such a save now refuses a file that is a link leading out of the plugin's folder, and a template whose file is damaged is no longer saved over.
- **Codex seats**: the effort picker offers the levels the current models take (low to ultra, and persistent) and no longer `none` and `minimal`, which the API refuses. A turn the server refuses at its start now shows the reason, also on Muse seats.
- **Teams**: when `team.json` holds a test-runner setting this version does not know, `[agent:team runner]` now names it and says a newer Clodex probably wrote it, instead of calling the whole setting invalid.
- **Assistant**: it can now read what a team's lead saved as memories, each with the date it was saved, to answer what was decided or learned on a project and why. These are the lead's own notes, not your rulings: after reading them the Assistant sends nothing you did not ask for. Teams on this Clodex only.
- **Plugins**: editing a plugin's template twice without a Re-scan no longer undoes the first edit, a save no longer drops the credentials in the template's proxy address, and a body that is not a template is refused instead of written.
- **Assistant**: a machine that refuses the connection's token is now shown as such in Members, instead of as running an older Clodex.
- **Assistant**: its small state files (pending replies, permission requests, proposals) now survive a crash of the machine: a damaged file is kept aside and named in the log instead of being read as empty and saved over.
- **Teams**: a ticket board that could not be read for a moment (for example when the system is out of file handles) is no longer replaced by the next change. The change is refused and the board stays as it was.
- **Sessions**: a Claude seat resumed after its role's system prompt file was edited now gets the change as a prompt update. Before, the CLI kept the text from the seat's first launch until the next compact, and nothing said so.

## 5.309.0 — 2026-12-27
- **Web page**: the Plugins menu on a node's web page now shows how many plugin updates wait, as the desktop's does ("Manage Plugins… (2 updates)").

- **Web page**: Manage Plugins on a headless node now lists a plugin the node cannot run, with the reason ("needs the desktop app" for the browser pane), instead of leaving it out without a word.

- **Web page**: Export as Markdown from a node's web page no longer leaves a copy on the node: the file is removed once the browser has downloaded it (or after ten minutes if it never does), and two exports of one session on the same day no longer overwrite each other.

- **Web page**: six more menu commands have a keyboard shortcut on a node's web page: New Workspace (Alt+Shift+N), Preferences (Alt+,), Show IPC Traffic (Alt+Shift+B), Screen (Alt+Shift+T), New Agent (Alt+Shift+A) and New Skill (Alt+Shift+S). The menus show them, and tooltips on the page no longer name Cmd keys that do nothing there.

- **Web page**: with two pages open on one workspace, the page you are using now sets the terminal size. A page sends its size again when it comes to the front, so the terminal no longer keeps the size of the page you left.

- **Headless nodes**: a restart notice whose Enter was lost no longer counts as delivered when another message was written into that session in between; it is typed again in full.

- **Web page**: a page left in the background no longer overrides the terminal size set by the page in use, also when both pages load again after a node restart.

- **Web page**: "Speak replies on this device" now works on a node's web page: the final reply of the session you are looking at is spoken by your browser, with a voice that runs on your device (a browser without one says so, and no reply is sent to a speech service). One browser at a time speaks; ticking it on another device moves speech there. A node no longer speaks through its own speaker while its web page is served.

## 5.308.0 — 2026-12-27
- **Memory warning**: Clodex now checks its machine's memory every five minutes and puts a note in Requests when memory runs short, or when one process has kept growing for one to two hours. On a Mac "short" is the system's own pressure warning. On a Linux node with a memory limit it is programs holding three quarters of that limit, and a node whose container has no limit gets the growing-process warning and the kill notice only. A second note comes only if it turns critical, and on Linux a separate one says so when the kernel killed a process for lack of memory. The note gives the largest processes by name and size (only your own and well-known system services are named). Clodex takes no action on its own. Preferences has the switch, on by default.

- **Headless nodes**: a restart notice that was still being typed into a session when its workspace finished starting is no longer offered to that session a second time, and the start log gives the real session count for `default` when the workspace list cannot be read.
- **Headless nodes**: the same now holds for a restart notice that was fully typed before the workspace finished starting but whose Enter was lost: it is submitted, not typed a second time.
- **Web page**: the log viewer goes back to the newest line after a read of the log that failed, instead of jumping to the top of its window.
- **Web page**: text selected in the bottom panel now reaches the agent from a node's web page as it does on the desktop, when the selection preference is on: a selection rides the session's next request once, and Copy hands the text to the agent at your next message. Only a page that may type into terminals can do this, and only for sessions of the workspace it shows. While one page holds a selection for a session, another page cannot clear or replace it.

## 5.307.0 — 2026-12-27
- **Headless nodes**: a node now starts the saved sessions of every workspace at start, not only those of `default`. Before, sessions in any other workspace stayed down after each restart until a page opened that workspace. **At the first start after this update, sessions that have been down since an earlier restart start again by themselves, and messages and reminders waiting for them are delivered**; archive a session to keep it down. `node headless-main.js --startable` lists, without starting anything, what a start would bring up. `CLODEX_WORKSPACES=default` keeps the old behaviour exactly, and a set `CLODEX_WORKSPACES` is still the exact list. A team's test box follows the same rule.

- **Web page**: the wirescope links in the cache and cost popovers are no longer shown when this browser has no route to the node's proxy, as already for the run bar and turns; all of these links are now also left out when the node's proxy address is one only a browser on the node's own machine can reach.
- **Web page**: View ▸ Open Log File is now on a node's web page, for a page that may type into terminals. It shows the last 512 KB of the node's log beside the selected session, read-only, opens at the newest line, and reads the log again each time the menu row is chosen.
- **Teams**: a merge test that waits for a suite runner no longer gives up after 75 minutes when most of that time it was only waiting its turn behind another ticket's merge test: that waiting is not counted, and the runner is asked again when the turn comes. If the loop does give up without a new ask, the message says when the runner was last asked. The second run of a red suite now uses the runner time limit in force when it starts, not the one from the start of the merge. `[agent:task list]` shows "runner unreachable, retry N of 6" instead of "testing its merge" for a ticket that only waits for a runner, and the node's log records when a runner attaches again after a silence.

## 5.306.0 — 2026-12-27
- **Assistant: a project whose lead has left no note is asked at once again.** Asked what is going on in a project, the Assistant reads the lead's handoff note; where there is none, it again puts the open part to that lead in the same turn instead of waiting to be told. After a note was read, a reply that starts with "Yes," and then plainly asks for a send to a named lead ("Yes, ask the rides lead whether…") is now accepted; "Yes, ask them." still is not, because it names no lead.

- **Teams**: a ticket seat that goes idle with its ticket still open now gets one message from the ticket watchdog after 5 idle minutes and two further checks, a minute apart, that nothing is moving; before, the first came at about minute 32. It goes out once per ticket round and seat, only when that seat has no command, test run or monitor running, nothing waiting to be delivered and no text being typed, and it tells the seat to keep waiting if it is waiting for something. The lead is not told. `earlyWakeMs` in the team's team.json sets the idle time (0 turns it off). The wake and the alarm to the lead after 30 minutes are unchanged.
- **Web page**: the theme is now the node's. A theme chosen on a node's web page (View ▸ Theme or Preferences) is stored on the node, its other open pages follow at once, and a browser that opens the node later starts in that theme. Before, each browser kept its own and the node never learned it. A browser that already had a theme chosen hands it to the node the first time it loads after the upgrade.
- **Web page**: the Window menu shows for each workspace how many sessions it holds and how many of them are running, as the desktop does, and marks a workspace that another browser tab has open as "open elsewhere".
- **Web page**: two controls that could only fail are no longer shown on a node's web page: the wirescope links in the run bar and on turns when this browser has no route to the node's proxy, and the Terminal tab of a seat that runs on a peer.
- **Web page**: a turn that failed is now told on a node's web page as the desktop tells it, with the seat's name and the reason, and so is a Restart When Idle wait that was given up. Before, both were only written to the node's log.

## 5.305.0 — 2026-12-27

- **Web page**: Restart Clodex… on a node's web page now asks as the desktop does. With seats working it offers Restart When Idle beside Restart Now and says who is busy; with a restart already pending it offers to cancel it or keep waiting. Before, it restarted at once and cut running turns. On the desktop and the web alike, an answer to the pending-restart question is dropped when that pending restart was replaced in the meantime.
- **Assistant**: asked how a project stands, the Assistant reads the lead's note and no longer tries to put a question to that lead in the same answer, which Clodex refused and which left the answer saying only that nothing was sent. It now says which part it could not confirm, and asks the lead when you tell it to.
- **Web page**: Forget in the Memory viewer works on a node's web page, for a page that may type into terminals; before, the button was shown and always failed. On the desktop and the web alike, Forget is now refused when that memory was changed or removed elsewhere since the list was read, and the list is read again.

## 5.304.0 — 2026-12-27

- **Web page**: text typed and not yet sent, in a seat's message box, in the composer below a terminal or in an answer in Requests, is still there after the page reloads itself following a dropped connection, and after a reload by hand. It is kept in the tab's own storage and ends with the tab. Attached images and unsaved edits in a file tab are not carried.
- **Web page**: a session's right-click menu no longer offers the two Reveal in Finder rows, which a browser cannot carry out, and Open in Terminal there selects the session and opens the bottom panel's Terminal tab. A plugin's read-only prompt, agent, skill or template opens in the side panel (View file) where the desktop reveals the plugin's folder.
- **Web page**: New Workspace, and Open on a workspace in the Window menu, open it in a new browser tab, as the desktop opens a second window, so two workspaces can be side by side. When the browser blocks the new tab, the page goes there itself as before. Rename… is offered for the other workspaces too: it opens that workspace in a new tab with its name ready to edit.
- **Assistant**: asked what is going on in a project, the Assistant can read the note the team's lead last wrote for itself at a compact, clear or reload, next to the board and the activity. Clodex keeps these notes from this version on (the newest 40 per lead, on the machine the lead runs on). A note is shown as the lead's own account with its age, and after reading one the Assistant sends nothing to a lead in that turn unless your message asked for a send.
- **Web page**: the Workbench works in full on a node's web page: saving a file, staging, unstaging, discarding and committing, switching and creating branches, fetch, pull and push, creating and removing worktrees, and moving to another folder or worktree (Up and Go to folder are back). On the desktop and the web alike, a change is now refused when the session's Workbench folder was changed from another window in the meantime, instead of landing in the other folder. A plugin can mark a method "operator" in its manifest: callable from the desktop and from a web page that may type into terminals.

## 5.303.0 — 2026-12-27

- Teams: a seat template that sets Claude's permission mode to `manual` keeps that flag when a lead spawns the seat. Claude renamed the mode `default` to `manual`; before, only the old name was kept, and the new one was removed as if it granted something.
- Web page: the browser now raises a notice for an agent's shout and for a seat in another workspace that needs you, as the desktop does. A click on a "needs you" notice brings the page forward and opens Requests. A direct message no longer raises a browser notice; the row still pulses.
- Web page: a file dropped on an agent's terminal view is now uploaded to the seat and its path typed at the prompt, as on the desktop. Before, the page only asked you to switch to the composer view.
- Assistant: when you state how you want something in one project to be, correct something about it or decide something about it, it now tells that team's lead in the same turn and reports the answer. Before, it did so only for a request or a question its records could not answer. It does not pass on a thought you call undecided, a hypothetical, words you quote from someone else, something you take back or anything you ask it to keep to itself, and it asks which team you mean when a statement names two.
- Assistant: a message it sends to a lead now carries your own words below its wording, under a line that says Clodex copied them and, where you asked for the message, that you did. The copy is left out, with a line saying so, when you ask to keep part of what you said back. With the router off, a message that names exactly one project that has a team goes to that project's role; a project name under three characters does not count.
- Messaging: a long message to a Codex seat is now submitted. Before, a message over 3 KB was typed into the seat's input box and left there with a new line under it, because Enter followed too closely for Codex to take it as a submit; the same held for any one-line delivery of up to 200 characters. A message file is now kept for 24 hours instead of 30 minutes, so a seat that reads late still finds it.
- Web page: a sandboxed team is listed as "name — sandboxed" in the Teams menu, as on the desktop. Before, it looked like any other team and a click opened the roles editor.

## 5.302.0 — 2026-12-26

- Sidebar: a subagent's row no longer shows while its parent session is hidden by the filter. Before, a subagent that started under a hidden session stayed visible until the list was next redrawn.
- Web page: on a Mac, Option with a digit no longer switches session when that key types a character on the keyboard's layout, such as `[` or `{` on a German one; the character reaches the terminal. Alt+Shift+F opens Find in the terminal, and the Edit menu has a Find in Terminal row. Before, only Cmd+F opened it, which a Windows or Linux browser cannot send.
- Web page: the Copy buttons (the drawer's selection copy, the login command, the diagnostics banner, a sandbox port's address) fall back to the browser's older copy command where the browser gives no clipboard, as on a page served over plain http from another host name. A copy that fails now says so. Before, they threw or did nothing there.

## 5.301.0 — 2026-12-26

- Proxy: the bundled wirescope is v0.6.92. The CLI's "no visible output" line no longer reaches the API from an agent's main conversation, as a live request or in its history, whoever wrote the turn before it. Before, a line that followed a person's message or a resumed seat stayed in the history. A session that still carries such a line rewrites part of its cache once.

## 5.300.0 — 2026-12-26

- Tickets: a ticket whose path names an existing file now uses that file's folder, whatever the file's ending. Before, only six endings were recognised, and a ticket that named another file stopped at its review with a write error, after the work was done.
- Sidebar: the first session's row no longer appears under the note "No sessions yet." and then jumps up. The note now goes the moment the row is added.

## 5.299.0 — 2026-12-26

- Phone page: the session list no longer shows a shell session. A message sent to one from the page was always refused.
- Release check: a node's web page is now opened before every release, as the desktop window already was. A throwaway node is started, its page is loaded, each dialog the page offers is opened and closed, and any error stops the release.
- Release check: the web page check now also runs a session through the page. It creates a shell session on the throwaway node, types a command, reads the output from the page and deletes the session.
- Release check: the phone page of the throwaway node is opened too, and its connection and session list are read. Nothing is sent from it.

## 5.298.0 — 2026-12-26
- The `clodex-team` tickets listing marks what `[agent:task list]` marks: a ticket that is stopped and needs its lead, a ticket in verify, a test-box hold with its reason and next retry, and report, staging, promotion and unreviewed tickets.
- User guide: the how-to page now says how to choose a Codex seat's model, send a message and read what seats said to each other, see a seat's cost and context, rename a seat, file a ticket, see what a merge is waiting for, add a second account, message a seat on another machine, limit what a peer sees, open a hand-started node's web page, open the phone page, pause a sandbox, install a plugin and find its settings, find the Requests inbox, and update the desktop app.
- Three texts corrected. Preferences no longer says a page without a token is open to anyone: unless the app was started insecure, it answers at most on the machine itself. A sandbox's Pause entry says that it only disconnects. The share tick's tooltip says that unticking hides your agents and does not stop a message sent by name.
- Proxy: the bundled wirescope is v0.6.91. After a seat ends a turn with nothing, the CLI adds a "no visible output" line; the proxy already answered it without a model call, and now also removes it from the seat's history when the turn's input was Clodex's own (a ticket notice, a reminder, another agent's message). A line that follows your own message stays. Clodex tells the proxy which input is its own through `WIRESCOPE_MACHINE_INPUT_RE`, set by default and replaceable from the environment Clodex is started with. It takes effect when Clodex restarts, and each live seat that carries such lines rewrites part of its cache once.

## 5.297.0 — 2026-12-26

- `[agent:exec stop] {"seq":N}` ends one of a seat's own running exec runs (the number is in the start acknowledgement and in `[agent:exec status]`). It needs no grant. A test run sent to a runner is cancelled there, so the slot is free again. A stopped run is not undone. An exec definition named `stop` can no longer be reached.
- `[agent:exec status]` no longer loses a run that is still going when the seat has started 20 newer ones.

## 5.296.0 — 2026-12-26

- Ticket loop: the early delivery on a repeated merge-conflict hold now runs only when that ticket's own report is still waiting, and its traffic row no longer calls itself a ride cap.
- Sidebar: a peer seat's row, the peer bar and the shared-file and cache toasts now show the address agents use (`worker@lab`). A peer's header shows that address beside the node's own name when the two differ. Before, the window showed only the node's own name, while agents wrote the label typed when the peer was added.
- The session hover card shows the seat's team, and the account of a live seat that is not on the default one. An archived, sleeping or exited row shows no account.
- A quota notice to a team lead is now sent as `team`. It was sent as `clodex`, and on a host with a seat of that name it arrived looking like that seat's message.
- `[agent:who]` names the team of a local seat that is on another team than the asker's: `crypto-lead (idle 12m, team crypto-app)`.
- `scratch` can no longer be taken as a seat name: it is the sender name of a probe's summary.
- A seat created with an account in the New Session dialog shows the account on its row at once. Before, the row and its hover card had no account for up to 30 seconds.
- A restart that is waiting no longer kills a command an agent started during the wait: each run now holds it for up to 10 minutes of its own. Before, the 10 minutes were counted from the restart request, so a run started later was killed as soon as the host went quiet. A run started late in a wait can outlast the wait's own limit (30 minutes, 45 while ticket work is held); the restart is then dropped with a notice and has to be requested again.

## 5.295.0 — 2026-12-26

- Ticket loop: in the review-first lane, and on a report ticket, a hand's done report no longer wakes the lead by itself. It rides to the lead's next turn, the way the verdict notice already does, and arrives at the latest 30 minutes after the close; the report is on the board at once. A hand that needs the lead first closes with `[agent:task done <id> now]`; any other extra word on `task done` is now refused instead of dropped. `"doneReport": "wake"` in team.json keeps the old delivery.
- Ticket loop: when a report ticket's done report rode, its ACCEPT now wakes the lead and carries the report in the same turn; before, both waited for the lead's next turn. A ticket held again on the same merge conflict delivers a riding report at once to an idle lead. A lead blocked on a permission dialog gets a riding report only after the dialog is answered, which can be later than 30 minutes.

## 5.294.0 — 2026-12-26

- Sessions: Export as Template confirms the save and names the env keys it left out of the template.
- The empty main pane no longer says "No sessions yet" beside sleeping or archived seats, and New Session's Mode hint no longer says "set by hand" after a template was picked.
- Team popover: the reviewer line shows a review while one runs (it showed one during the suite check and none during the review), and a hand's line names its ticket through the review.
- Tickets: the text board marks a ticket that is stopped and needs the lead, and `task retry` on a rework that was not sent names the verb that sends it.
- Sessions: a restart asked from a status-bar menu for a sleeping seat now says the seat is asleep. Before, nothing happened and nothing was said.
- The empty main pane no longer says "No sessions yet" beside exited or failed seats.
- clodex-monitor: the output of a command that ends at once now arrives before its "target exited" line. Before, the two could arrive in the other order, and an agent woke to the exit without the output.
- clodex-monitor: a command that floods its output is stopped the moment the limit is crossed, and the "too noisy" notice is sent once.

## 5.293.0 — 2026-12-26
- Docs: 12 statements that disagreed with the code are corrected (README.md, docs/at-a-glance.md, docs/exec-tools.md, docs/sessions.md, plugins/README.md, plugins/what-plugins-can-do.md, plugins/git-branches/README.md, plugins/tickets-viewer/README.md, renderer/index.html).
- Docs: the how-to page covers deleting a team, turning the Assistant on and off, putting a seat back on an earlier conversation, and a seat's memories and reminders.
- Headless nodes: `--stop` answers "stopped" only after the node's process has ended; before, it could answer a moment earlier.
- Headless nodes: a node started with `--background` that is stopped while it is still starting is reported as a failed start, not as started.
- Docs: 11 statements about teams and tickets that disagreed with the code are corrected (README.md, docs/teams.md, docs/sessions.md, plugins/tickets-viewer/README.md, renderer/index.html).
- Sessions: saving a program-controlled seat's template under a new name keeps its class, sleep and environment settings, and creating a team with a missing template is refused before the team is written.
- Tickets: `[agent:task add <role> done:report]` files one report-only ticket on a team that otherwise merges code: its task-folder artifacts are reviewed cold, and no suite or merge runs. `done:code` does the reverse on a report team.
- Tickets: a report-only ticket on a role with its own work tree now gets its own tree, and its `done` is refused if the tree holds a commit or a changed file, instead of the seat working in the shared checkout.
- Docs: 12 statements about nodes and the Assistant that disagreed with the code are corrected, and the peering page says what a node's token opens (cli/README.md, docker/README.md, docker/web/README.md, peering/README.md, docs/peering.md, docs/messaging.md, docs/operator-assistant.md, docs/assistant-chat.md, docs/recipes/two-instances.md).
- Reminders: `[agent:remind cancel for <ticket>]` cancels the reminders you bound to that ticket and names them.
- Tickets: the note that a template's grants were dropped is said once for a lead and a set of grants, not on every dispatch.
- Tickets: `task accept` on a report-only ticket held for a commit no longer advises merging it.
- Several messages now name menus and commands that exist: the empty exec command list (Library ▸ Exec Commands), the busy-terminal refusal (Preferences ▸ Traffic optimization), the runner's work folder refusal (Preferences ▸ Test boxes), `clodexctl attach` without a terminal (`exec`), and the help line of `deploy --src`.
- Teams: creating a team in a new work tree while the awake limit is full no longer removes that work tree.
- Sessions over HTTP: creating a seat from a template now answers with `warnings` that name every template env key that was dropped, and says when the request's own `env` is ignored because a template is named. Before, both were silent.
- Templates: `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is now an allowed template env key.
- Sessions: saving a seat's settings with restart on a sleeping seat no longer starts it outside the wake path (its row stayed "asleep" and the awake limit was skipped); the change is stored and applies at the next wake.
- Teams: when a team is created but its lead seat is not, the message names the team's folder, and the new work tree is kept for every such failure, not only at the awake limit.
- Tickets pane: a ticket that is done and not yet closed out stays listed whatever its place in the list, and says what it waits on and since when (for example "accepted: waiting on t1's merge (12m)"); a merge test that waits for the suite lock no longer reads as running.
- Tickets pane: two states that showed nothing are named: a rework that could not be sent to a hand, and a merge whose close-out needs the lead.

## 5.292.0 — 2026-12-26
- Messages: when a dm to another machine gets no answer within 5 seconds, the notice now says that it may have arrived and how to repeat it safely with the same reference, instead of "NOT delivered: timeout"; for a peer older than 5.126.0 it says a repeat can deliver it twice.
- Tickets: the warning that a reply spoke of a ticket while nothing was filed no longer appears after `[agent:task start]` or `[agent:task assign]`.
- Requests: `[agent:shout resolve]` on a plain note is refused with a sentence that says a plain note is never open.
- Intents: the reply to an unknown intent lists every valid one; it lacked `team`, `team-create`, `ctl` and `profile`.
- Headless nodes: `node headless-main.js --status` says whether a node started with `--background` is running for this data folder (pid, version, uptime, what it listens on, session count), and `--stop` asks that node to shut down and waits until it has. Both reach the node through a private socket in its data folder; neither sends a signal, and a record whose node no longer answers is reported as stale and left as it is.
- Notices: a seat that missed several upgrades gets one upgrade note that names the version it was running under and the current one, instead of one note per version.
- Messages: the dm tool that subagents use accepts `target` as another name for `to`.
- Exec commands: the description of `clodex-monitor` now matches what it does (output waits for the next turn unless `wake` is set; the command's exit always wakes the seat).
- Teams: a lead created from a stock Claude lead template can use `[agent:probe]`, which its prompt already taught. Leads that exist keep the grants they have.
- Assistant: the console shows a command's reply as text, names where a message was sent and what started it, and the project list changes the topic.
- Assistant: the console's Settings has a button that turns the Assistant off, scheduled checks included.
- Sessions: a program-controlled seat made in the New Session form keeps its template's class, sleep rule and environment, and exporting such a seat as a template keeps them too.
- Sidebar: a seat that falls asleep while the window is open keeps its row, marked asleep.
- Messages: a dm to another machine whose connection is cut after it was sent is reported as "may have arrived", like a timeout, and the notice says that the 10 minutes for a safe repeat count from the first send.
- Notices: when a seat's waiting notices pass the limit of 20, the upgrade note is kept and the oldest other notice is dropped.
- Assistant: when it is turned off and its settings file cannot be written, it says that it is off until the next restart instead of that nothing changed; a refused command shows the service's own sentence.
- Tickets board: the questions for Close and Cancel say that no checks, review or merge will run and that the seat, its branch and its folder stay.
- Headless nodes: the log file is now rotated while the node runs, not only at start, so a node that runs for weeks keeps at most two log files of about 5 MB each.
- Headless nodes: the record a background-started node keeps in its data folder is on the list of files a sandboxed seat cannot read and the phone-access server will not serve.
- Headless nodes: a node started with `--background` keeps running and answering when the terminal that started it is closed, and `--stop` ends it in under a second (measured on macOS with scratch folders, under Node and under Electron run as Node).
- Proxy: the bundled wirescope is v0.6.90. Claude Code sends its "no visible output" line in a new form since 2.1.331, and v0.6.89 forwarded every one, each billed as a turn. v0.6.90 answers the line itself again when it is the last block of a streamed request from a seat's own conversation and the rest equals the request before it. A subagent's request, or one where other text follows or surrounds the line, is still forwarded. It takes effect when Clodex restarts.

## 5.291.0 — 2026-12-25
- clodexctl: an empty or blank value for one of these flags is refused before the command runs, with a message that names the flag: `--ctx`, `--namespace`, `--kube-context`, `--chart`, `--src`, `--region`, `--profile`, `--cluster`, `--host`, `--env-file`, `--claude-token-file`, `--token-file`, `--subnets`, `--security-group`, `--assign-public-ip`, `--target`. Before, for most of them an empty value was treated as if the flag had not been typed, so `deploy node --helm --kube-context "$KCTX"` with the variable not set used kubectl's current context.
- Browser pane: the pane's helper process handles a terminal hangup (SIGHUP) the way it handles SIGTERM.
- Headless nodes: when startup has finished the node logs one line, `startup complete` or `startup incomplete`, that names what it listens on and how many sessions it restored, and for an incomplete start what is missing and why.
- Headless nodes: `node headless-main.js --background` starts the node detached from the terminal. The command waits until the node reports its startup complete, prints the pid and what it listens on, and exits 0. If the node does not get there (a port in use, a web page that would answer only 503, another node on the same folders) the command says why, exits non-zero and leaves no node running. Stop a background node with SIGTERM to the pid.

## 5.290.0 — 2026-12-25
- clodexctl: `upgrade node --image @sha256:…` on helm (a digest with no repository) is refused at once with a message that names `--image`. Before, the refusal came later, after the cluster had been read, and named `--set image.repository`, a flag that was not typed.
- Headless nodes: a node started in the foreground of a terminal or an ssh session now stops cleanly when that terminal closes (SIGHUP): it shuts its sessions down, releases its lock and logs the signal, as it does on SIGTERM. Before, it died at once without any of that.
- clodexctl: `upgrade node --image :1.2.3` on helm (a tag with no repository) is refused at once too, with a message that names `--image`.
- Layout: a long name no longer pushes the last control of a head row out of view in the side pane and the selection popover; the name is cut with an ellipsis instead. A cut name or ticket title shows in full on hover.
- Layout: a long seat name in a pushed file's "pushed by" label no longer pushes the Diff, File, Edit and Open buttons out of the side pane; the name is cut with an ellipsis and shows in full on hover.
- Layout: in the Team popover, a long role name next to a long account label no longer pushes the expand button out of its row; the role name is cut with an ellipsis and shows in full on hover.

## 5.289.0 — 2026-12-25
- Transcripts: a ticket row whose title is longer than the pane no longer pushes its time out of view; the title is cut with an ellipsis.
- Inbox: a note about a terminal seat waiting on a dialog now says to answer it in that seat's terminal, where it pointed at the attention view, which has no control for it. A plan-limit note dates its reset when that is on another day (`resets 28 Dec 03:00`), and a second startup question for another folder replaces the first folder in the note.
- Web: `clodexctl web` opens the node's page at `/?via=tunnel`, so links to the node's own loopback are refused with a reason instead of opening a tab that cannot load (add `&wirescope=PORT` after forwarding that port). A forward you made yourself on a port other than the node's own no longer counts as a browser on the node for the peer arrow.
- clodexctl: an empty or blank `--image` (an unset variable in a script) is refused on `deploy --docker`, `deploy --fargate` and `upgrade node`, as is `--tag` on `deploy --docker` and `upgrade node`, and `--param ImageUri=` on `deploy --fargate` and `upgrade node`. Before, an empty value was not refused: `deploy --docker` deployed the default image, `upgrade node --tag` on helm and fargate moved the node to the version this clodexctl ships, `deploy --fargate --image` left the image unset (the template's own on a new stack, the previous one on an existing stack), `upgrade node --image` on fargate deployed the template's own image, and `upgrade node --image` on helm upgraded to the chart's own version.
- clodexctl: an empty `--repo` or `--branch` on `deploy --ssh`, `deploy --ssm` and `upgrade node`, and an empty `--set image.repository=` on helm, are refused with a message that names the flag. Before, the first two installed from the default repository or branch without saying so, and the third gave the chart an image name with no repository.
- Installer: when the service's PATH lists another Node ahead of `~/.local/bin` and that Node cannot run Clodex, the install stops with `service-path-prefers-another-node` before downloading anything. Before, it installed a Node the service never used, and did so again on every run.
- Installer: a service PATH entry whose `node` is a link to the user-local Node no longer stops the install. A run refused by a check before the install (the service's PATH, the machine's architecture, a missing `xz`) no longer says first that it is installing a Node. When the stop comes after the install (`service-path-prefers-another-node`), the log names the Node the service's PATH finds and what to do about it, or says it finds none. The line for a downloaded Node that does not start now shows the error: it skips blank lines and the `#` marks of Node's own error banner.
- Release checks: the renderer smoke test now checks that a time carrying a date fits its row and its pane and is not cut off inside its own box, in the Requests inbox, in transcript rows (the ticket row included) and on the Assistant's activity page. `--shots DIR` makes it write a screenshot of every surface it opens.
- Tests: two tests of the test runner itself no longer fail a merge test when the machine is loaded (the placement of a marker in a captured stream, and a 30 ms re-run limit). Each such failure cost a second full run.
- Tests: the hook watchdog test that samples a real process tree is listed as a known slow test, so a merge test on a busy machine no longer fails on that test's time alone. A full run no longer reports a skip-list entry as stale when the tests it names ran. The container image build leaves out ticket checkouts kept inside the repo (`.clodex-wt/`).

## 5.288.0 — 2026-12-25
- Assistant: on its activity, conversation and members pages a time from another day now shows its date (`21 Dec 21:33`), and its year when it is from another year. Until now every row showed hours and minutes only, so a four-day-old failure read as today's.
- clodexctl: `upgrade node` now refuses to move a node to this clodexctl's own version when the node runs a newer one (name the version with `--tag`, or pass `--force`), and warns when a named target is older. A `--tag` upgrade of a Helm release pinned by digest now clears the digest, and the upgrade fails when the node does not report the target version afterwards. Before, an older clodexctl silently downgraded a newer node, and a digest-pinned release reported success while the old image kept running.
- Tests: a seat's own test run that takes no suite lock now uses fewer workers while a merge test holds that lock, so the two no longer fight for every core. No test is left out, and the result line names the worker count.
- Web: on a node's page, the arrow that opens a peer's web page now opens it in a new tab of the browser that asked. Before, it said "Opened" and opened nothing. A peer reachable only through a tunnel on the node is refused with the reason when the browser is not on the node.
- Claude seats: a startup question other than folder trust (accept Bypass Permissions mode, resume from summary, use this API key, allow external CLAUDE.md imports) now shows the seat as blocked and holds waiting messages, as do an MCP form, a teammate's permission request and an agent that needs input. Before, a waiting message and its Enter could answer the open question.
- clodexctl: `upgrade node --image repo:tag` now clears a Helm release's digest pin as `--tag` does, a Fargate `--param ImageUri=…` is treated as the named target, the target line names the digest when `--set image.digest` wins over `--tag`, and `clodexctl help upgrade` describes the downgrade refusal.
- Installer: a Linux node is now installed and upgraded on a Node that has `node:sqlite` (22.13 or later). A box whose Node is older gets the user-local Node 22 the installer already used for a box without Node, and the log says why. Before, Node 20 was accepted, and such a node started without the folder ownership lock and the message store.
- clodexctl: `upgrade node --image` without a tag or a digest is now refused on Helm (it rendered the invalid reference `repo:`), the warning about a digest in a `--values` file appears only when a file on that run sets one and names the file, and the target line shows the digest when `--set image.digest` wins over `--image repo:tag`.
- Installer: on Linux the Node check now looks where the service will look (the unit's own PATH), so a newer Node that only the deploy session can see (nvm, for example) no longer passes while the service runs an older one. A downloaded Node that cannot start on the box (an older glibc, for example) now says so instead of blaming its version.
- Nodes: a headless node whose console output is closed under it (the reader of its stdout or stderr went away) no longer dies on the next log line. It notes the closed stream once in `clodex.log` and keeps logging to the file.
- Inbox and transcripts: a time from another day now shows its date (`21 Dec 14:05`) in the Requests inbox, in a seat's transcript rows and in the line a seat gets when the operator replies to its shout. Until now these showed hours and minutes only.

## 5.287.0 — 2026-12-25
- Tests: a run of named test files is now recorded as a files run. Before, it was recorded as the hand's own-scope run, which it is not.
- Release: the pty leak probe now counts terminal handles on Linux too, and reports that it cannot see, instead of `ok`, when a terminal it holds open is missing from the count. Before, it looked for a handle name only macOS uses, so on Linux it always printed `ok`.
- Web: on a node, a seat's `[agent:file open]` is now refused with a reason that names `[agent:file view]`, and the traffic log shows it as refused. Before, it failed without a reply and the log showed the file as opened.
- Web: a folder path that does not exist on the node is now reported in the folder prompt, which asks again with the typed text. Before, a mistyped folder was treated as Cancel.
- Codex stream seats: a server request the app does not support now gets an error reply at once. Before, it got no answer and the turn waited until someone interrupted it.
- Codex and Muse stream seats: a failed turn (an unknown model, a usage limit) now shows its reason as a failed turn. Before, the seat went idle as if the turn had finished.
- Web: on a node with no page open, `[agent:file view]` no longer tells the agent that `[agent:file open]` still works. It says that no page is open to show the file in.
- Headless nodes: a node now refuses to start on a data folder or a Clodex home that another running node holds, or whose ownership it cannot establish, and says which folder and why. Before, two nodes started at the same instant both got in and erased each other's records.
- Sandboxes: a sandbox can now be deleted from its row in the peer list (right-click the row, also when it is paused or stopped). Before, Delete was only inside Window ▸ Manage Clodex Sandboxes…, and a paused row offered nothing but Resume.
- Ticket loop: an accepted ticket whose merge can no longer be built because the trunk changed the same lines now goes back to its hand by itself, once per ticket, naming the accepted commit, the trunk commit and the conflicting files; the next review is asked what the resolution could undo on either side. Before, every such conflict escalated to the lead. A second conflict on the same ticket, and a conflict that is not a plain content conflict (a rename, a delete, a binary file, a mode change), still escalate.
- Seats: when a seat's CLI exits with an error within ten seconds of starting (a flag it refuses, a model it does not know, a version too old), the notice now carries the CLI's last lines of output instead of only the exit code.
- **Release: a probe proves the built app can hold the folder lock.** `scripts/release.sh` now runs `scripts/host-lock-probe.js` on the dev tree and on the built DMG, and stops when the packaged app cannot take, refuse and hand over the folder ownership lock. The recipes now say which shared-folder layouts are covered.
- **Hosts: the desktop app takes the folder ownership lock too.** A second Clodex that shares the data folder or the Clodex home with a running one, desktop or headless, now refuses to start. The desktop shows a dialog naming the folder and its owner, with Try Again and Quit.
- **Suite runner: a long-lane job that asked to run alone is told the true reason.** Such a job never runs alone; its result used to say the runner's owner had set the runner to ignore the request. The runner now names the reason, and the sentence says which one applied.

## 5.286.0 — 2026-12-25

- Tests: a test file whose results were cut short now fails the run instead of being counted as green with fewer tests.
- Tests: a hung test run is now ended at the run timeout, and the one-line test digest also fails a file whose results were cut short.
- Web: the Teams menu on a node's web page can delete a team, with the same checks and confirmation as the desktop menu.
- Security: Nodes: a saved token file that exists but cannot be read now stops the peer wire from starting instead of starting it without a token, and a failed read of a sandbox's token file no longer replaces its tokens or drops its Claude login.
- Reminders: a timed reminder (`in`, `at`, `every`, `cron`) no longer fires in a loop when the reminders file cannot be written.
- Tests: skipped tests are now listed by name with their reason, and a full run fails on a skip that is not in the checked-in list.
- Messaging: an intent written at the start of a later text block of a Claude response is no longer missed.
- Operator assistant: a question or a quoted line that mentions a permission request no longer counts as your answer to it.
- Security: Codex seats: an intent quoted in a tool's output (a file the agent read, a log) is no longer executed; only the agent's own reply is scanned.
- Security: clodexctl: an ssh deploy no longer passes the Claude login to the installer's child processes, and a failed aws call no longer prints the deploy script.
- Peers: a large backlog of messages waiting for another machine is now delivered in parts instead of being lost.
- Helm nodes: replacing the Claude login now restarts the pod, so the node uses the new login at once instead of keeping the old one until its next restart.
- Agents are now pointed at the Requests button, the name the control has, when they raise a note for you.
- Operator Clients: a revoked client can now be removed from the list.
- Security: Suite runner: a machine can no longer list, read or cancel test jobs another machine submitted.
- Messaging: a code fence that follows a list marker now quotes the intents inside it, and two long messages to the same agent that begin alike are both delivered.
- Security: Seats: a seat with protected credentials can no longer read a node's token files or the service files that name them.
- clodexctl: `patch session` with only `--proxy` or `--restart` no longer erases the session's saved launch arguments (its model and permission mode).
- **Security:** on a node's web page, opening a file fetched from a peer can no longer run that file as a page with your session; `[agent:file open]` now refuses the same link and script file types a click already refused.
- Teams: a merge that was already waiting now follows a change of the team's trunk or merge lane, and a test that was already failing on the trunk is recognised when one run was on a test runner and the other on this machine, so a good ticket is no longer sent back or reverted for it.
- Web page: a malformed address no longer crashes the node (one request could stop the node and every seat on it), and a node whose web port is taken now starts without its web page instead of exiting.
- **Security:** a seat allowed to run clodexctl verbs can no longer make it read a file from this machine and send it to a node.
- Ticket teardown: `task accept` keeps a worktree that holds untracked files even when git is set to hide them, and one whose checked-out commit is on no branch.
- **Security:** a lead's `team template-save` keeps the credential sandbox and the disabled tools of the template it replaces and refuses a save that would loosen them; before, a bare save removed both without a word and the next hand started unsandboxed.
- Team box: `sandbox port add` refuses the ports the app itself listens on and ports under 1024, and on a running box a port Docker rejects is no longer kept in the box's settings, where it made every later start fail.
- Operator assistant: reading the board of a team with a long ticket history on another machine no longer fails as unreadable; the board answer now carries the open tickets and the most recent closed ones.
- Peers: a request with a wrong-typed body can no longer crash the app.
- **Security:** the Assistant's git reads ignore commands planted in a repository's git config, as the rest of the app already did.
- Cost: a seat's total, and its ticket's, no longer lose everything spent before a context clear; requests on a model with no known price are counted and shown as "at least" instead of adding $0 unnoticed.
- Plugins: a ref can no longer point the fetch at another repository, and install refuses when the fetched commit is not the one that was shown.
- Worktrees: starting a ticket no longer unregisters other live worktrees whose folders it cannot see; that broke git in a team box's trees when the desktop started a ticket, and the reverse.
- Docs: the plugin pages now say that a plugin is trusted code running with the app's full access; three passages suggested a plugin could not reach a key.
- Web page: a save from a node's web page no longer clears fields the dialog left untouched (the system prompt, and the effort, intents, plugins, env, exec commands, MCP servers and skills of a hidden section).
- Sandboxes: Delete while Docker is not running now keeps the row and says to start Docker, instead of dropping the row and leaving the container behind.
- Sessions: a restore that runs while a ticket seat is still being created no longer starts a bare shell under that seat's name.
- Suite runner: a team's `runner run:<minutes>` may now be up to 90 (was 36), so a full suite that needs more than 36 minutes on a runner can pass the merge gate. Both machines need this version: an older runner still stops a run at 36 minutes, and the home now says so instead of sending the run.
- Context: a seat on a 1M model that is missing from the window table is no longer shown with a 200k window.
- Logs: a record written after a crash in the middle of a line is no longer lost with the broken line (the Assistant's ledger, events and routing logs, and the operator log).
- Phone page: the browser cookie is now a random session id instead of the node's wire token, and its name includes the node's port. Another service on the same host name no longer receives the token, and two nodes on one host listening on different ports no longer sign each other out. A phone is asked for the token once after the upgrade, and that sign-in removes the old cookie from the browser.
- Seats: stopping a headless seat now also ends commands it started in another process group, and a monitor ends when its seat is deleted.
- Teams: a roster file that exists but cannot be opened is no longer replaced by a new one at start, which removed seats bound by hand.
- Exec commands: `clodex-monitor` and `clodex-run-tests` now run under the calling seat's file restrictions when that seat is sandboxed. A sandboxed seat could read denied files through them.
- API proxy: its status, admin and control pages now need a token that only Clodex holds, and the proxy no longer attaches the Codex login file to requests. A test box on the same machine could reach both.
- Exec commands: a run now ends when its wrapper dies, when its seat is deleted or accepted, and when the app quits; after a crash the next start ends a run it left behind before telling the seat to start again.
- Monitors: a persistent monitor started moments before its seat is removed now ends with it.
- Plugins: a plugin that hangs, exits or crashes while loading is now held back after repeated failed launches, as one that throws already was; before, the app could not start again until the plugin's folder was removed by hand.
- Security: Operator assistant: a replaced API key is masked at once, tool results are masked before the model sees them, and client tokens are masked in the log and in threads.
- **Security:** suite runner: a project whose setup paths pass through a link can no longer make the runner delete, move or expose a folder outside its own job.
- Sessions: a new seat whose name differs from an existing one only in upper and lower case is refused; on macOS both used one folder, and deleting one erased the other's memory and messages.
- Cost: replies that are not streamed, streams cut before their end and keep-warm pings are now counted; before, each was booked as zero.
- Reviews: a verdict now counts only for the commit and the round its reviewer was given. An ACCEPT that arrived after a reject could merge a newer commit nobody had reviewed.
- Assistant: removing a peer now also removes the token the Assistant had stored for it.
- Plugins: a plugin's damaged state file is now moved aside instead of erased, and the browser plugin treats every service as restricted until its settings are saved again.
- Operator clients: a client token now reads only the tickets of the team it is scoped to, also when two teams share a folder, and the seat-files read never returns a node's token file.
- Stores: an accounts, cost or settings file that cannot be read is now moved aside or left untouched, and never overwritten. Before, adding an account or saving a cost could erase everything in a damaged file.
- Assistant: a damaged settings or thread file is now moved aside and reported. Before, the Assistant switched itself off without a reason and switching it on erased its settings, and a damaged thread failed on every message.
- clodexctl: `--ctx NAME` now chooses the node even when `CLODEX_URL` is set in the environment; before, the variable won and the command went to that node.
- Operator assistant: switching acting off or pressing Stop now also halts a send or a permission answer that was in its final check, and a turn that has received a lead's reply sends nothing further.
- Tests: a seat's own test run now uses the same runtime as the merge test, so a test cannot pass for the hand and hang the merge. A test run's child processes now end when the run is stopped.
- **Security:** a team's box can no longer make the desktop overwrite a file outside the box's own folder, freeze the app with a special file, or put a line that reads as the operator's into its lead's input.
- Reviews: an ACCEPT that is conditional, or that lists blocking items under a heading the loop did not know, is no longer merged as a clean ACCEPT; the lead is told which line stopped it.
- Reminders: an on-context reminder no longer fires again on every check when the reminders file cannot be written.
- Ticket loop: `[agent:team regen-paths]` names files a script builds; a merge conflict confined to them is rebuilt by that script in the would-be merge and tested, instead of going back to a hand.
- Ticket loop: merges that waited for a test run to finish now come back together and in the order they first waited, so `merge-batch` forms pairs and no ticket loses its turn; a merge escalated after an hour behind the test lock can be retried with `task retry`.
- Tests: a sandboxed seat's own test run now names the tests it cannot run inside its sandbox, and such a run is never taken for a full run.
- Terminals: closing a terminal seat now releases its pseudo-terminal. Before, each one stayed open until the app quit, and after about 500 terminal starts no terminal could open on the machine.

## 5.285.0 — 2026-12-24

- Seats: a sandboxed seat's temp folder is removed when the seat is renamed or deleted, and leftovers are cleared at start, and a session store that cannot be read clears nothing.
- Peers: after you save a session's proxy on another node, an earlier reply that arrives while the save is still in flight no longer brings the old proxy password back for the next save.
- clodexctl: the import report no longer prints the password of a web address that changed since the last import.
- Operator assistant: a peer that is no longer offered is not shown under a label made from its old web address.
- Docs: the deploy guides now state that agents on a containerised node run as the node's own user and can read its tokens; the container is the trust boundary.

## 5.284.0 — 2026-12-24

- Inbox: a note written by the app itself is marked as such and signed `Clodex (app)`, so it can no longer be mistaken for a note from an agent that happens to be named clodex.
- Merge lanes: the scratch checkout of the pre-merge measurement is also placed like a ticket's worktree, so a team root reached through a link in a folder the app cannot write no longer loses that measurement.
- Merge lanes: a test already failing on the trunk is recognised as such by a tested merge when the team root is reached through a link.
- Seats: a seat whose shell runs in the CLI's sandbox gets a temp folder of its own; before, every such seat shared one and could overwrite another's scratch files.
- Sessions: saving a session's settings from a client that sends no proxy no longer resets its proxy to Default.
- Merge lanes: a merge retried because the suite lock was busy no longer forgets that an earlier batched publish may already have landed.

## 5.283.0 — 2026-12-24

- Team sandbox: `sandbox up` and `status` now report the version the box really runs and say when its image is older than the requested ref; a leftover source folder no longer blocks a start.
- Security: a Docker-deployed node and a team's test box receive their tokens as files, so no process in a newly created container carries them in its environment. A container created by an earlier version keeps its tokens in its environment until it is recreated, and a team's test box needs one `sandbox rebuild` after the upgrade: `sandbox up` says so. Seats run as the node's user and can still read the token files.
- Tests: the child-process scanner also catches forked children, a zero timeout and a child with no kill signal.
- Inbox: a note about a seat waiting on a permission dialog is raised only if its lead has not answered within three minutes, and closes itself when the dialog is answered.
- Merge lanes: the scratch checkout of a tested merge is placed like a ticket's worktree, so a team root reached through a link in a folder the app cannot write no longer stops the lane.

## 5.282.0 — 2026-12-24

- A team on `merge-lane candidate` or `review-first` can set `merge-batch 2`: two accepted tickets waiting for the same trunk are tested in one merge and the trunk moves once. If that run is not green, each merges on its own as before.
- Tests: `scripts/run-tests.js` records how long each test file took and can list the slowest; `--shard i/n` runs one balanced part of the suite.
- Assistant: sessions on an API key now go through the same proxy chain as every other session, so their traffic can be inspected the same way; a lost proxy is reported within seconds.
- Ticket loop: at start, a lead seat that is gone no longer delays the automatic re-check of other held trunks; the notice goes to the team's current lead.
- Web: a node's web page shows when a newer Clodex release is available, as the desktop app does, with Check for Updates… in its File menu.
- Web: a session can be exported as markdown from a node's web page as a browser download, without the save dialog.
- Web: the menu bar of a node's web page has an Edit menu (Undo, Redo, Cut, Copy, Select All) and View ▸ Reload; Paste stays on the keyboard.
- A seat that exits in the middle of a context clear no longer raises a "did not complete" notice five minutes later; the hold is settled when the seat is started again.
- Security: a headless node no longer passes its own tokens on to the sessions and commands it starts, and can read them from a file instead of the environment. Proxy and peer addresses are shown without their embedded password.
- Web: a team's test box page is opened from the desktop app only; from a node's web page the link could not reach the box and is no longer shown.

## 5.281.0 — 2026-12-24

- A merge check the test runner refuses because it is restarting is retried automatically instead of holding the trunk at once.
- A team can set `merge-lane review-first`: a finished ticket goes straight to review, and the full suite runs once, on the accepted merge, before the trunk moves.
- With `merge-lane review-first`, a branch that adds a slow test is sent back to its hand instead of stopping at the lead.
- Ticket loop: a lead's manual trunk check that a restart dropped is now always reported, also when the machine's host name changed or the lead seat that asked is gone, and a missing asker no longer delays the automatic re-check of a held trunk by five minutes at every start.

## 5.280.0 — 2026-12-24

- With `merge-lane candidate`, rejecting, cancelling or re-speccing a ticket while its merge is being tested stops the merge cleanly (and is refused in the moment the tested merge is being published), and the board says what each accepted ticket is waiting for, naming the merge that will really run before it.
- A hand's own test run now waits for the suite lock as long as the ticket loop does (90 minutes) instead of being refused after 15.
- Git operations that only read refs and commits no longer start an extra git process each.
- With `merge-lane candidate`, a red trunk is measured once so tickets are not sent back to their hands for failures they did not cause.
- Workbench asks before pushing to a remote that is a local folder, and before staging a nested repository, because either runs that repository's own hooks.
- Security: hooks that a repository defines in its own git config are no longer run by Clodex's git operations.

## 5.279.0 — 2026-12-24

- A ticket's hand is retired once its work is accepted, or when it has sat idle through review; rework starts a fresh hand on the same branch, so finished hands no longer hold slots.
- The Messages view (File ▸ Messages and the sidebar footer) is available on a node's web page, so dms on a headless node can be read there exactly as on the desktop, by whoever can already type into that node's seats from the page. The web page's IPC traffic log follows the desktop's too: stored dms are not drawn twice. The phone page is unchanged.
- Transcript file watches are released when a session ends, so a long-running app no longer accumulates open files.
- A review that accepts with "MUST-FIX: (none)" followed by explanatory bullets is merged instead of being stopped as if it had must-fixes.
- Saving a setting no longer sends stored peer tokens back to the window or the web page.
- A team can set `merge-lane candidate`: an accepted ticket's merge is tested before the trunk moves, so the trunk is never held or reverted for a failing merge.
- A ticket seat's row in the sidebar and the tickets viewer show what the loop is doing with the ticket (checking, waiting for the suite, in review, waiting on a held merge, stopped) and for how long. The web page shows the same.
- Agents started by a node no longer inherit that node's own web and peer tokens from its environment.
- On a suite runner, a job that has waited 30 minutes takes its turn in arrival order, so a team's own test runs are no longer starved by a stream of ticket checks.
- On a node's web page you can now close and reopen notes, answer questions in the inbox, see requests from every workspace and jump to their seats, read the sandbox setup log, set lead exec grants, toggle the raw screen, discover sessions, delete a workspace, and get a notice when a session finishes.
- With `merge-lane candidate`, a restart in the middle of a merge finishes or redoes it safely; nothing is left unverified, a merge reverted meanwhile is not announced, and only test checkouts the loop itself made are cleaned up.
- Merge checks tell the team's test runner which merge they are testing (`CLODEX_MERGE_SHA`, `CLODEX_MERGE_BASE`), on this machine and on a suite runner.
- The Assistant's sessions on the Claude plan now go through the same proxy as every seat, so they show up in wirescope under the Assistant's name.

## 5.278.0 — 2026-12-23

- The ticket boards (`task list`, `clodex-team tickets` and the tickets viewer) now mark a merge that is being tested, left unverified (with the cause) or waiting behind another one, and `task list` names each held branch and who can end its hold; a merge that passed only on a second run shows the tests that failed first on the done list.
- Ticket checks queued behind other suite runs are now served in order and no longer give up while the queue is moving.
- The Assistant's settings (acting, model, backend, phone) are in one Settings panel, opened from the console header and from Preferences; the header shows them as a one-line summary.

## 5.277.0 — 2026-12-23

- When a team's test runner gives no result after a merge, the tests no longer start on this machine if the team is set to `fallback:hold`, a restart is waiting, or this machine recently could not finish them: the merge is kept as unverified and the lead is told why.
- The Assistant now answers with Claude Sonnet 5.6 by default; a model you chose yourself is kept. On the API account the Assistant now needs clodent 0.11.3 or newer.
- The Assistant is now told to cite the record that holds the detail, put an open question or conflict first with both sides dated, say when it found nothing newer than an old record, and always say what was and was not sent when you name a seat it may not reach.
- After a merge, tests that fail on this machine because the team's test runner gave no result are now run a second time, and the merge is undone only if the same test fails twice; if the second run fails on other tests or gives no result, it is kept as unverified and the lead is told both results. A merge left unverified by a restart or a crash is checked again once when the app starts.
- After a merge, tests that fail once on this machine and pass on the second run no longer hold up the merge: the ticket closes and the notice names them as a likely flake. A merge is also no longer undone for tests that were already failing on the trunk before it; it is kept as unverified and the lead is told which ones.
- `scripts/release.sh` now refuses to start while master carries a merge whose tests have not passed yet, and names the ticket and the two ways to end that hold.
- Before undoing a merge whose tests failed, when there is no test result for the trunk as it was before that merge, the tests now run once on that earlier commit in a temporary checkout; if they already failed there, or that run gives no result, the merge is kept as unverified and the lead is told why.

## 5.276.0 — 2026-12-23

- The Assistant can run on the Claude subscription login instead of the API account (Assistant settings, Backend); on that backend scheduled checks are off, and a reached limit stops it with a one-click switch back instead of moving to the API account by itself.
- The Assistant no longer cuts off an answer at three minutes while it is still waiting for a lead's reply or a consult it started.
- Assistant spend on the subscription login is shown as an estimate, separate from billed API dollars.
- A merge whose test run after the merge was cut short or gave no result is now kept and reported as unverified, instead of being reverted; a merge is reverted only when the tests ran to the end and failed on that exact commit.
- With many saved sessions the app no longer freezes for a second or two every 30 seconds while it refreshes the sidebar.
- Closing, retiring or restarting an agent no longer freezes the app for up to several seconds on macOS, and its context meter and attention state update without delay.
- While a trunk has an unverified merge, later merges onto it wait and start by themselves once it is verified or released, instead of piling further unverified work on top.
- The Assistant, asked what an agent is doing when a team's running agents could not be listed, now says they could not be read instead of that the team has none.
- A lead can re-run the tests on a merge left unverified (`task verify`) or end the hold with a recorded reason (`task unhold`).
- The Assistant checks for a newer record before answering, cites per statement, and passes on only what you said.

## 5.275.0 — 2026-12-22

- An agent that repeats a successful send through the Clodex MCP tools is no longer told the call failed three times.
- A sandboxed agent can no longer read the message store file directly or write to the folders plugins are loaded from.
- Plugins can be installed, enabled or changed only from the desktop app, not from the web or phone page.
- The app's main process no longer opens a debugger port when another local process signals it.
- When a test run on a runner does not finish and the suite is run again on the team's own host, the lead is now told at once, with the limit and what happens next; before, the ticket only looked stuck.
- The app also refuses to start with a browser remote-debugging flag.

## 5.274.0 — 2026-12-22

- The `opus` and `sonnet` model aliases, and the stock team templates, now use Claude Opus 5.6 and Sonnet 5.6. Seats already running keep their model until they are respawned.

## 5.273.0 — 2026-12-22

- A long command an agent started is no longer lost when the agent's session is respawned while it runs (for example by a compact that refreshes its prompt): the result is delivered and `exec status` still lists the run.

## 5.272.0 — 2026-12-22

- File ▸ Messages opens a searchable view of the message store: every direct message between agents on this host, with who sent it to whom, when, and whether it arrived. Only the operator's desktop app can open it.
- A lane reply now reads the skipped count from a line such as `SKIPPED: 37 tests not run`, not only `skipped: 37`.
- A message that waited for an idle agent is now marked delivered in the message store once the agent receives it, however it is delivered and also across a restart.
- Bundled wirescope is v0.6.89, which prices Claude Opus 5.6 and Sonnet 5.6 at their own rates.
- Direct messages no longer appear in the IPC traffic area of the desktop app: they are under File ▸ Messages, which now updates as messages are sent and shows a count of new ones on its button. If the message store is switched off, they stay in the traffic area as before.
- A lead can ask for a runner's shared read-only folders with `[agent:team runner share <name> <version>]` instead of editing the team file.
- Cost figures price Claude Opus 5.6 and Sonnet 5.6 at their own rates; a model newer than the price table now raises the unpriced warning instead of silently using an older model's rates.

## 5.271.0 — 2026-12-21

- A seat can read back the direct messages it sent or received with `[agent:dms with <name>]`, `[agent:dms find <words>]` and `[agent:dms id <id>]`, also after a clear or compact. Only the two participants see a message's text; a lead sees its team's traffic counts, never the text.
- The message store masks bare credential-shaped strings (provider API keys, GitHub and Slack tokens, private key blocks, bearer tokens, 64-character hex tokens) before a message is stored, in addition to named secrets.

## 5.270.0 — 2026-12-21

- A test runner can run a team's named long lane: extra arguments for the team's own test script and a time limit above 36 minutes, up to a ceiling the runner's owner sets in Preferences (90 minutes by default, 0 turns it off). A runner takes one long job per home at a time and starts ordinary jobs first. A lead defines a lane with `[agent:team runner lane <name> run:<minutes>] <arguments>`; a seat runs it with the `lane` field of the test command and gets back the counts and the exact commit tested.
- Rejecting a ticket while its verify suite is running now stops that suite, and its shadow run on a runner, instead of leaving them to run to the end.
- Clodex now keeps every direct message between agents, and the operator's panel messages, in a local store on each host (90 days by default, set in Preferences; 0 turns it off). Nothing reads it yet: search follows.

## 5.269.0 — 2026-12-20

- Move to a peer: a seat too large for the receiving host is refused before it is stopped, with its size and what to do, instead of failing halfway through the transfer.
- Sessions: a seat whose working directory is a symlink has its transcript found, and placed after a move, in the folder the Claude CLI actually uses.

## 5.268.0 — 2026-12-20

- Move to a peer: a seat whose memory still sat in the old per-kind folder moved without it; the move now carries it.

## 5.267.0 — 2026-12-20

- Teams: `[agent:team exec-list]` lists live seats and seats holding a grant, and counts the rest, instead of printing every seat the team ever had.

## 5.266.0 — 2026-12-20

- Ticket loop: a CHANGELOG conflict where one side only dropped a blank line is merged automatically, keeping both entries.
- Teams: a lead can give its team's own exec commands to seats on its team (`[agent:team exec-grant <seat> <id>]`, `exec-revoke`, `exec-list`), without the operator opening each seat's settings. Limited to commands defined in the team's own exec folder that the lead may itself run; a checkbox in the team popover switches it off.

## 5.265.0 — 2026-12-19

- Inbox: an agent can raise a note as a question (`[agent:shout ask]`); a question stays outstanding until you answer it or it is withdrawn.
- Inbox: questions are marked as such; you can mark one handled or reopen it, and filter to open questions or to those withdrawn on your behalf.
- Assistant: asked what is waiting on you, it lists the outstanding questions agents raised whatever their age, says which were withdrawn on your behalf, and labels its guess over older notes as a guess.

## 5.264.0 — 2026-12-19

- Assistant: asked what is waiting on you, it names the unanswered notes leads sent you, checks notes from any sender against the project records, and its counts cover the whole inbox.
- Assistant: the host's own quota notices no longer show up as notes that may need you, and a peer team's waiting counts cover its whole inbox.

## 5.263.0 — 2026-12-19

- Assistant: your own questions are answered by the lighter model by default; the stronger one is a choice in the Assistant's settings, at about 4 to 5 times the cost per answer.
- Assistant: asked what is waiting on you, it lists only what is still open, uses the project records to tell what was settled, and counts what it could not check instead of listing it.

## 5.262.0 — 2026-12-19

- Assistant: a question about a team goes to that team's assistant even when the choice was uncertain, and 'what is new' goes to it when there is only one team.

## 5.261.0 — 2026-12-19

- Assistant: finds a team's lead when asked for it as 'lead', can list permission requests through its general assistant, and marks an inbox note settled only when its subject is; a ticket merged by the lead after a failed merge step shows as merged.

## 5.260.0 — 2026-12-19

- Assistant: your own questions are answered by a stronger model, automatic checks stay on the lighter one, and each answer's cost is recorded at the rate of the model that gave it.
- Assistant: tells apart what a lead said from what it was told, no longer offers settled or replaced items as open, shows whole ticket titles, gives a consulted answer once, and lists what each release contained.

## 5.259.0 — 2026-12-19

- Remote terminal: a command sent to a nested shell on another machine no longer occasionally arrives without its first character when that machine is busy.
- Assistant: a tool called by its short name no longer fails the turn, the general assistant can list pending permission requests, and an answer handed between assistants always reaches you.
- Assistant: finds a lead when you name it by role, says why a lead sent a ticket back, tells you how old a seat's output is, and lists every release of a long period.

## 5.258.0 — 2026-12-18

- Assistant: says why a ticket was sent back, counts merge failures and suite holds as failures, tells apart when work was finished, accepted and merged, and reads the releases of a period live.
- Assistant: a week of a busy team's activity fits one answer, 'since I last asked' works whichever member answers, and it looks at what a lead is doing when asked.

## 5.257.0 — 2026-12-18

- Assistant: when a member's tool calls are refused or a turn runs out of time, the operator is told it failed and the turn's cost is recorded; member prompts name tools exactly as they must be called.
- Assistant: can say what happened on a team in a given period, including tickets that were reworked, escalated or cancelled, what the work cost, and what is new since you last asked; inbox counts are true totals.

## 5.256.0 — 2026-12-18

- Assistant: looks up project records kept on another machine it holds a team on, and says what is still waiting right after it answers a permission request.
- Assistant: searching records on another machine finds the ones holding most of your words, not only those holding all of them.

## 5.255.0 — 2026-12-18

- Ticket loop: a seat or reviewer that fails to start because the CLI is updating itself is started again, up to three more times.
- Ticket loop: `[agent:task retry <id>]` sends a ticket that escalated before its review back through the step that failed, so the loop reviews, merges and tests it itself.

## 5.254.0 — 2026-12-18

- Assistant: tells you when a seat on any team it holds is waiting for a permission, shows the exact request, and allows or denies the one you name; it never answers a request you were not shown.
- Assistant: permission requests from seats a lead spawned outside a role are heard too, and you can answer a request from the phone once it has been shown there.

## 5.253.0 — 2026-12-18

- Operator protocol: a node lists the permission requests its seats are held on and accepts an allow or deny for one, bound to the exact request shown; a request that changed or was already answered is refused.
- Ticket loop: a ticket whose seat failed to start and was assigned again is verified, reviewed and merged like any other; it used to close without review.

## 5.252.1 — 2026-12-18

- Assistant: a question that names a machine or a team now reaches the member that holds it; before, the generalist could answer that it found nothing.
- Assistant: a message to a lead is delivered when the machine's name is given where the team belongs.
- Teams: a listed JSON file is merged when both tickets append to the same list even if one of them also changed the file elsewhere; before, any other change in the file made the merge escalate.
- Assistant: each member is told which teams it holds, so a question about one of its teams is asked of that team's lead instead of being declined.

## 5.252.0 — 2026-12-18

- Assistant: acts on a team on another machine over the connection you already have; no client token is needed. A client token is now only a way to limit what one client may do.

## 5.251.2 — 2026-12-17

- A seat spawned by another seat inherits that seat's tool denies; the spawn reply now names the ones added beyond the template, so a missing tool is explained at spawn time.

## 5.251.1 — 2026-12-17

- Teams: a listed JSON file is merged by adding the new entries as written, so a hand-formatted file is no longer refused.

## 5.251.0 — 2026-12-17

- Operator clients: access given for a team no longer carries over to a new team created under the same name.
- Assistant: a team on another machine that was replaced by a new team of the same name is no longer followed; it asks you to assign it again.
- Teams: the lead can name append-only files (`[agent:team union-paths …]`) whose merge conflicts between two tickets are resolved by keeping both sides, as CHANGELOG.md already is.

## 5.250.1 — 2026-12-17

- Test runs: each run now keeps its own failure log, so another seat's run can no longer replace it before it is read.

## 5.250.0 — 2026-12-17 — Operator clients: scoped access for an outside assistant, and the Assistant acting on other machines

- Remote server: an operator client can be given its own token, limited to named teams and named reads. Such a token opens only the new /api/op/v1 routes and can never type into a seat.
- Operator clients: ticket and seat-attention events for granted teams are available as a stream.
- Operator clients: a client granted it for a team can message that team's lead or ask it for status. Each request carries an operation id, so a repeated request is not delivered twice and its outcome can be looked up.
- Operator clients: project records, a seat's files and the inbox can be granted for reading.
- Settings: Operator clients. Create a token for an outside client, choose per team what it may read and whether it may message that team's lead, and revoke it.
- A headless Clodex can give an operator client scoped access from a local owner command.
- Assistant: a peer Clodex can give the Assistant its own scoped access; Members shows what each peer team allows.
- Assistant: can message the lead of a team on another Clodex, when that Clodex has allowed it.
- Assistant: escalations and permission holds on peer teams reach it at once, and are found again after a peer restarts; it says when it stopped hearing a machine, and says it only in checks and questions across projects.
- Operator clients: revoking a client from the command line closes its open event stream at once.
- Assistant: a project member now asks the lead of a team on another machine when that machine allows messaging its lead, and says so when it does not; the Members tab marks a peer team that machine grants this client nothing as "not allowed by that machine", and a refusal at the link check is logged with its destination.

## 5.249.1 — 2026-12-16

- Fixed: Clodex now waits until a Codex agent has reached its prompt before typing a message into it, so text can no longer land in a second startup question.

## 5.249.0 — 2026-12-16

- Changed: when a name is refused because a stopped agent still holds it, the message now says so and how to free it.
- Changed: a Codex agent no longer needs its hook approved again in every new folder, and Clodex no longer leaves a `.codex/hooks.json` file in the agent's folder. Codex asks once to trust Clodex's hook; after that new folders start without the question.
- Fixed: a Codex agent stopped at one of Codex's own startup questions (hook review, folder trust, update) now shows as blocked and its lead is told; Clodex no longer types a waiting message into that question, which could answer it by accident.

## 5.248.2 — 2026-12-16

- Fixed: the Assistant no longer reports a long-finished ticket as escalated because of an old merge error left on it.
- Changed: each peer in the Peers dialog now shows whether you share your agents with it, and you can change it there.

## 5.248.1 — 2026-12-16

- Fixed: a memory attached to a message is no longer dropped part-way through the reply when you start typing your next message.
- Fixed: the Assistant no longer says it did something and then corrects itself in the same reply; it tells you once, after the step, what happened.
- Fixed: a node deployed with clodexctl to Docker or with the Helm chart now runs with an init process, so finished background processes are cleaned up and no longer accumulate.
- Changed: the Assistant treats the text of your own teams' tickets as quoted material, as it already did for a peer's, so an instruction written inside a ticket is not acted on.
- Fixed: when a team's board is long, the Assistant now always sees every open ticket in full and is told how many closed ones were left out.

## 5.248.0 — 2026-12-16

- Changed: a node's startup diagnostics are written to stderr, not stdout.
- Added: the Assistant now hears when the ticket loop gives up on a ticket for any reason, and when a seat is waiting on a permission answer, and tells you in its scheduled check.
- Changed: when the Assistant's records do not answer a question about a project, it asks that team's lead and brings you the answer, and no longer stops at what it could find.
- Changed: when a ticket is stuck, the Assistant now reads what it is waiting on directly, and for a permission question it says the team's lead is the one being asked.
- Changed: in the Assistant's Members view, teams on another Clodex are in the same Add team list, marked read only.
- Changed: Share my agents no longer lists the short-lived seats a team makes for one ticket or one review; a peer sees your leads and standing seats.

## 5.247.1 — 2026-12-15

- Added: on the phone page you can stop a reply you asked for. It stops that reply only; anything it already sent stays sent.
- Fixed: a team assignment the Assistant proposed is still there after a restart.
- Fixed: the phone page no longer misses messages after Clodex restarts.
- Changed: the Assistant no longer marks a record it cites as "cited without reading" when the record was named in what it was given; a record named only inside another record it read shows "cited from a mention, not read".
- Fixed: switching the Assistant's acting Off now also stops a sub-assistant that was still starting.

## 5.247.0 — 2026-12-15

- Fixed: the Assistant's scheduled checks no longer fill a project's conversation: a check with nothing to say leaves no trace, and one that writes to you leaves only its note.
- Fixed: a message to the Assistant no longer waits for a scheduled check on the same project; the check is stopped and runs again at its next time.
- Fixed: the Assistant's list of noticed ticket events no longer grows without end; events older than 7 days that every project has seen are dropped each night.
- Fixed: the Assistant no longer reports an empty Inbox when the Inbox could not be read.
- Fixed: the release's packaged-app probe could report a failure for an app that passed, when its watchdog cleaned up too early.
- Added: the Assistant can be reached from the phone page: read the conversation and send a message. Off until you turn it on in the Assistant's settings.

## 5.246.1 — 2026-12-15

- Assistant: every 30 minutes each sub-assistant looks at the ticket changes that queued up and writes to you only when something needs you, with a note in your Inbox. It cannot send anything on its own in that check.
- Added: Assistant: a sub-assistant can cover a team on a peered Clodex. It reads that team's board, tickets and seats and notices ticket changes; it cannot send anything there.
- Fixed: asked what is new, the general assistant now says what changed on each project instead of saying that changes are waiting.
- Fixed: the Assistant checks which release contains a piece of work before calling it released or unreleased.

## 5.246.0 — 2026-12-15

- Added: The Assistant notes ticket events as they happen (opened, done, reviewed, merged, escalated) and brings up the ones that matter with your next message.
- Changed: The Assistant keeps one background conversation per project and one general one, each started when needed and stopped when idle.
- Changed: Assistant: you no longer need to address a project by name. Each message is routed to the sub-assistant whose subject it is; an unclear one goes to the general assistant.
- Changed: Assistant: sub-assistants answer at the same time, Stop ends only the answer you are looking at, and a running sub-assistant sees records written after it started.
- Added: Assistant: a Members view shows each sub-assistant and the teams it covers, and lets you assign a team to one. The Assistant can propose an assignment; nothing changes until you confirm it.

## 5.245.2 — 2026-12-14

- Fixed: In the Assistant console a sent message leaves the input at once and shows as working, and your messages carry the same icon as in a session's view.
- Changed: The Assistant knows how old its information is. For things that change, such as a version or a ticket's state, it checks a live source before answering, or tells you the date of what it has.

## 5.245.1 — 2026-12-14

- Changed: The Assistant answers as your assistant whatever project the question concerns, and reports the result rather than how it was obtained.
- Changed: The Assistant no longer loads every record of a project into each conversation. It starts from the open and most recent ones, adds the records relevant to each message, and looks up the rest when needed.
- Changed: The Assistant's model requests go through wirescope when it is enabled and running, so they appear there like any session's; without it they go direct as before.
- Changed: When the Assistant asks a team's lead something for you, it waits for the reply and gives you the answer; a late reply arrives in the conversation by itself.

## 5.245.0 — 2026-12-13

- Added: `node scripts/assistant-chat.js` is a terminal assistant that answers questions about your projects from their project records, one clodent session behind it, with its spend tracked per day. Experimental.
- Added: The Assistant (experimental, off by default): a conversation in the main window that answers questions about your projects from their records and from what it reads live (the board, a ticket, a seat's last output, your inbox), and can ask a ticket's lead for a status update as you. A switch sets acting to on, dry or off; every action and refusal is listed with its cause. Needs clodent 0.11.0 or newer and an API account.

## 5.244.4 — 2026-12-13

- Added: Project records. A record is a plain text file under ~/.clodex/memory/<team>/records/ stating one decision in numbered clauses. `node ~/.clodex/bin/clodex-records.js check <team>` lists what is currently live, what was superseded and by which record, and what conflicts; `show <id>` prints one record with its sources and history. Every record is shown as unattested.
- Added: The clodex-records exec command. A session you grant it to can write project records as it works. Records written this way name the session that wrote them; nothing yet checks who said the words a record quotes.
- Added: `node scripts/records-trial.js` compares a week of a session's records against an independent list of what was decided in its transcript, and lists what was never recorded.

## 5.244.3 — 2026-12-13

- Changed: The log now records how long a typed message waited for its memory attachment and whether a late attachment was actually withdrawn.
- Fixed: A memory attached to a message now stays for every step of that turn. Before, it was visible only to the first step, so an answer written after a tool call never saw it.
- Changed: Vendored wirescope v0.6.88.

## 5.244.2 — 2026-12-12

- Fixed: A peer added by import now shares this node's agents with it by default, like a peer added by hand; peers imported earlier are unchanged, tick Share my agents with this peer on each.
- Fixed: The log no longer repeats an unchanged relay roster line every 15 seconds per peer.
- Fixed: A memory attached to a typed message could miss that message and arrive with a later, unrelated one: on terminal seats the message was sent before the attachment was ready. The send now waits for it, up to 1.2 seconds, and an attachment that is still late is dropped.
- Fixed: A session could disown a fact it had just read from an attached memory when a later step of the same turn no longer showed the attachment; its instructions now cover that case.

## 5.244.1 — 2026-12-11

- Fixed: The Inbox loads 30 shouts and 30 other notes at a time, each with its own Load older button, instead of every unread note at once; headings and the badge still show the full counts.

## 5.244.0 — 2026-12-07

- Fixed: the release's DMG child probe could report a failure without the output the child printed; it now keeps that output until the report is written.
- Added: Memory Viewer: a search box above an agent's memories filters them as you type. Every word must appear in the memory's text, scope, id or source; the query is kept when you switch agents.

## 5.243.0 — 2026-12-07

- The automatic clear of wirescope capture logs now removes request and response bodies older than 7 days by default (was 30; a different age you chose is kept), and once a day also removes whole capture sessions older than 90 days, including their per-request records. Cost and report detail for a removed session is no longer available; lifetime totals are kept. Preferences → capture logs: change either age, or set sessions to never.

## 5.242.0 — 2026-12-07

- A command run through an exec grant now runs in its own process group, so a process inside it that signals its whole group can no longer take the Clodex host down, and a timeout ends its child processes too.
- Wirescope capture logs are now cleared automatically once a day: request and response bodies older than 30 days are removed through the proxy's own prune (Preferences → capture logs: change the age or turn it off). This is on by default, and the first run on an existing install may delete many gigabytes.

## 5.241.1 — 2026-12-07

- A team whose root is a symlink could not land its first staging ticket: the staging checkout was placed beside the symlink, not beside the repository. It now sits where ticket worktrees do, and a staging merge that stops at that gate is reported as `merge: on-staging`.
- A staging check or a promotion ran without the dependencies of a project whose packages are not at the repository root: the loop now links each directory the team declares under its test runner setup paths from the team root into the staging checkout and the promotion tree.
- The merge notice no longer claims a CHANGELOG entry is owed when the merge carried none; it says an entry is owed only for a user-visible change.

## 5.241.0 — 2026-12-07

- Ticket loop: a verify held because the home machine has the wrong architecture now says so instead of blaming fallback:hold, and a suite run stopped before it started no longer leaves an end row with no start in the run ledger.
- Deploy: on a Linux host with no xz the node install now stops before downloading and says to install xz-utils, instead of failing with a generic install error.
- `[agent:team staging <branch>|off]`: a team can name a staging branch beside its trunk, and `[agent:task add <role> staging]` cuts that ticket from the staging branch and merges it back there. The staging branch can never be the team's trunk. A staging ticket's verify runs only the branch's own tests, measured against the staging branch, on the home machine, and a green one merges at once: no cold review and no suite after the merge. The staging branch is for work that is not public yet. Staging tickets merge in a checkout of the staging branch that the loop keeps, so the team root stays on the trunk. `[agent:team staging check]` runs the full suite on the staging tip and reports to the lead without changing the branch; bare `[agent:team staging]` shows how far the branch is ahead of the trunk, how many of those merges were unreviewed, and the last full check. `[agent:team staging promote]` freezes the staging tip and takes it into the trunk as one ticket on the normal path: full suite, a cold review of everything since the last promotion, merge and post-merge suite. If the suite is red or the review asks for changes, nothing reaches the trunk and the fixes go to the staging branch.

## 5.240.0 — 2026-12-06

- `[agent:team runner arch:arm64|amd64|any]`: a team can require the architecture its test box runs on; a runner of another or unknown architecture is never picked, and with none available the run is undecided instead of running on the wrong one. Default any. The requirement travels with each job, and a runner of another architecture refuses it. A result stamped with another architecture is undecided, never a red, and the home suite decides for such a team only when the home machine matches.

## 5.239.0 — 2026-12-06

- The live-output, console and Codex session-start hook scripts now read their input before returning early, so the calling CLI never writes to a closed pipe.
- Opening a session's history no longer loads each transcript whole: a very large transcript (hundreds of MB) used to freeze the app for about half a second per file, and one over 512 MB lost its title and turn count. Linking a Codex session reads only the first line of each rollout.

## 5.238.0 — 2026-12-06

- On Linux, the live output of a bash call whose output file appeared within a few milliseconds of the call starting was sometimes never shown; file times there can trail the wall clock by one kernel tick.

## 5.237.0 — 2026-12-06

- `clodex-run-tests` takes `alone` (true or false) to ask for, or decline, the runner alone for that one run, whatever the team's `exclusive` setting; without it the team's setting applies as before.
- The release and cloud-review scripts no longer depend on BSD forms of `sed -i` and `script`, so their tests pass on Linux; releasing on a Mac is unchanged.
- An exec command that exits before reading its input can no longer crash Clodex; the write error was unhandled.
- On Linux, Clodex re-adopts a wirescope proxy left running by a previous start; it could not read the proxy's environment there.

## 5.236.0 — 2026-12-06

- A delegated suite run still waiting on a runner is withdrawn when a restart starts waiting on the host that submitted it, and is run again after the restart; a run already started finishes as before.
- The shadow comparison no longer counts a run as a disagreement, or lists a test as failing on one side only, when both sides failed the same tests and only the wording of a failure line differed.
- `clodex-run-tests` with `shots` now works on a local run: the tests are given the directory and write into it, and the reply counts what they wrote; before, a local run did not tell the tests where to write and reported that no shots were returned.
- A local suite run stopped by a signal, or stopped by the ticket loop because its ticket moved on, now gets an end record saying so; before, its start record was left open.
- A delegated suite run's record now also says how long sending the tree to the runner and reading the result back took, and the reply shows them when they are long; before, only queue, setup and run time were measured.
- A runner's status line now says why all its slots read as in use when fewer jobs are running, for example one job running alone.
- A team's lead is told once when a runner in its pool has had no usable box for the team's box definition for a day, and the runner's status line says since when.
- Ticket review: a branch with large binary files no longer fails verify with "maxBuffer length exceeded"; files of 256 KiB or more that are binary by content are listed to the reviewer (path, size, blob id) instead of dumped into the diff, and a branch that merged the trunk in is reviewed for its own changes only.

## 5.235.0 — 2026-12-06

- A host with a restart waiting no longer starts new delegated suite runs: a hand's run is refused and the seat is told when to run it again, a ticket's verify waits for the restart, and runs already submitted finish, so a node with constant test traffic can restart.
- A delegated suite run that ends unknown or with no summary now says why and quotes the run's last output lines where they were read, in the reply and in the run record; before, only a run killed at its time limit did.

## 5.234.0 — 2026-12-06

- The restart and upgrade refusals, the quit dialog and the clodexctl help no longer say "for other teams" about suite jobs the machine is running, since its own team's jobs are counted too.
- A transcript tail whose window starts exactly at an empty earlier period file no longer drops its first message or reports older messages as omitted.
- A long exec run's "still running" lines no longer pile up for a seat that is not taking turns: only the newest undelivered one is kept, and it is dropped when the run's result arrives.
- A deploy or upgrade's "still running" heartbeats and a ticket's repeated stall alarms no longer pile up for a seat that is not taking turns: only the newest undelivered one of each is kept.

## 5.233.0 — 2026-12-05

- A seat's sleep summary, the skill catalog and a remote describe of a live seat no longer read the whole transcript into memory.
- Describing a sleeping seat no longer reads its transcripts whole, and describe shows when a turn count is partial or could not be read, where it used to print 0. The skill catalog reuses its last read of an unchanged transcript and reads only what was appended to a grown one.

## 5.232.0 — 2026-12-05

- The wirescope proxy's log no longer grows without limit: it is rotated to a single .1 file once it passes 16 MB, at the proxy's next start, and the proxy's last lines are read from the end of the file, where a log over 512 MB used to lose the error text of a failed proxy.
- Exporting a seat's conversation, and fetching it from another node, no longer read the whole transcript into memory: the export streams it and leaves the previous file untouched if it fails, and a remote fetch returns the recent part and says when older records were left out. Both failed on a transcript over 512 MB.
- On the desktop app, an image pasted into a seat's input and sent with no text now reaches the agent. It used to stay unsent in the CLI's input while the input box cleared, and then went out, often more than once, with the next message that had text.

## 5.231.0 — 2026-12-05

- A stream seat whose turn is refused by the provider (out of credit, an auth or API error) is no longer reported as finished: the log carries the provider's message, the operator gets one "turn failed" notice, and who shows the seat as "last turn failed" until a turn succeeds.
- The conversation view works on a seat with a very large transcript: it reads only the recent part of the file, and afterwards only what was appended, where a transcript over 512 MB used to leave the pane on the plain terminal with no composer and no image paste. Pasting an image where it cannot be taken now says so.

## 5.230.0 — 2026-12-04

- Peers: after a network loss, a forward to a peer is retried at most 15 s apart (was up to 60 s). The log records each attempt until the retries settle at that pace, then one line when the forward keeps failing and one when it recovers.
- Test runs: a runner busy with its own cleanup now reports no free slot, so a run is sent to an idle runner instead of waiting behind the cleanup.
- Restart: a seat that another startup path had already brought back when the restore reached it is no longer logged as a failed restore or offered for retry.
- Test runs: `clodex-run-tests` takes `output`, a file that receives the last 256 KiB of the run's test output whether the run passes or fails, so a hand can read what a passing test printed.
- Wirescope: stopping or restarting the proxy no longer signals a process only because its number matches the one recorded before a reboot; the recorded process is now identified by its start time, or by its command line for a record written by an older version.
- Test runs: a suite lock left behind by a reboot or a killed run is no longer honoured just because an unrelated process now has the recorded number; such a lock is taken over at once instead of blocking each run for 15 to 20 minutes.
- Sessions: a seat can no longer be started twice when two starts of the same name overlap, and a workspace's sessions are restored by one run at a time, so a browser tab opening while a headless node starts does not restore the same seats again.
- Tickets: a seat whose start is still in progress is no longer cleaned up as failed when a second start of the same seat is refused.
- Locks: the start time that identifies a lock's holder on macOS is now read in UTC, so a timezone or daylight-saving change cannot make a running holder look like a different process.
- Returned screenshots: fetching them now stops when the run is cancelled and gives up after a deadline instead of waiting without limit.
- Test digests: a pool note cut from a long green digest line now keeps whatever part of it still fits once the other clauses are shortened, instead of vanishing.

## 5.229.0 — 2026-12-04

- Test runs: a run that is still waiting for a runner stops when the command that asked for it ends; before, it kept waiting for an unreachable runner for up to its queue limit and held a queued restart meanwhile.
- Test runs: the part of a run's result line that reports returned screenshots now comes first and is no longer cut off when the notes about runners are long.
- Headless nodes: after a hard power-off, a lock file whose process number now belongs to another program no longer stops Clodex from starting; before, the node refused to start every 5 seconds until the next reboot. The lock now records which process took it.

## 5.228.0 — 2026-12-03

- Test runners: when a runner host restarts, the node that sent a job now asks the restarted runner for that job's result before sending it again; before, a job that had already finished was run a second time and its first result discarded.
- Peering: a peer's response that is cut short after it began now fails that request at once; before, the request never finished, which could stop the periodic check of that peer until Clodex was restarted.
- Peering: a message to an agent on another node that is sent on a connection the peer had already closed is now sent once more on a new connection, and idle connections are closed before the peer closes them; before, such a message was reported as not delivered and had to be sent again by hand.
- Test runs: a hand can ask a run on a test runner to return the screenshots its tests wrote. `clodex-run-tests` takes `shots` (a directory) together with `files`; the tests write png or jpg files into the directory named by `CLODEX_SUITE_SHOTS` and they arrive in that directory on the hand's node (64 files, 40 MB a run). Both nodes need this version.
- Test runner pools: when a run waited on a busy runner, its digest now says why each other runner was not used (its box image was not ready, it was full, or it was busier), instead of only `ranked lower`.

## 5.227.0 — 2026-12-02

- Restart: a queued restart now waits for a ticket merge and its post-merge suite to finish however late they began, and no new merge starts while a restart is waiting; before, a merge that began more than 10 minutes into the wait was cut and left on the trunk unverified.

## 5.226.0 — 2026-12-01

- Test runner pools: when several runners are equally available, a job goes to the one this node sent a job to least recently, instead of always to the first one listed; a pick's record shows when each runner was last chosen.
- Peering: a request sent on an idle connection that the peer had already closed is retried once on a new connection, instead of marking the peer offline for a few seconds and holding messages to it.

## 5.225.0 — 2026-11-29

- The log line written when the test runner setting is applied from Preferences now names the slot count and isolation that were saved.
- Browser pane, Restricted interaction: a link to the current page without a fragment is followed (it reloads the page) instead of being refused as a jump within the page. clodexctl: a streaming verb against a local engine that is not running gets the same hint as other verbs.
- Test runs: a snapshot whose scratch copy of the git index is removed by the system's temp cleaner while it is being taken is retried once and then fails with an error, instead of sending a snapshot with an empty index; a split index emptied with `git rm --cached` still snapshots.
- Release preflight: the renderer smoke test now opens each dialog that has a menu entry (New Session, Sandbox, Peers, Discovery, Plugins, Create Team, Test Box Activity, Preferences, Help) in a real window and fails on any error raised while it is open.
- Browser pane: a page that keeps opening long-poll requests on one path (Google Drive's notification channel) no longer reads as "still busy" after open or a click; a new request on a path that already holds one open for more than 8 s is treated as background.
- Browser pane: `wait --net` watches for at most 100 s (was 120 s), so the reply comes back within the tool call.

## 5.224.0 — 2026-11-29

- Browser pane: a service can be set to Restricted interaction in the pane's Settings. Agents can then open, read, scroll and follow links on it, while typing, keys, selects and button presses are refused. Links are followed without a click. This reduces accidental changes and cannot rule out every change a link itself makes. A link that only points to a place on the same page is refused there, since following it would do nothing.
- The offer's boxes number is no longer shown: Preferences drops the Boxes field and `clodexctl get offers` drops the BOXES column. A machine's capacity is its test runner's Jobs at once, shown as SLOTS. Anything that parses the offers table by column position must drop one column.

## 5.223.0 — 2026-11-29

- Browser pane: a seat can watch a page's network for up to two minutes and read how long its repeating requests are held and how they overlap, for diagnosing a page that never reads as idle. A download refused for size now says the cap is fixed and a smaller selection works.
- The app's ctl panel now explains a failed call that went to the local engine with no token, as clodexctl already did; that hint no longer appears on unrelated connection errors. A restart wait counts a team with a long name under its own jobs.

## 5.222.0 — 2026-11-28

- An offer's boxes figure now equals the runner's slot total on a node that runs a test runner; before, it was a separately typed number that could disagree with the slots beside it. Preferences keeps the Boxes field in step when the runner's slots change or the runner is turned off.

## 5.221.0 — 2026-11-28

- Restart: the reply to a restart request no longer starts a turn in an agent that is already busy, and a held ticket that cannot be started is reported once instead of every minute.
- Tests: a hand's own test run now includes the checks that scan a whole folder when a file in that folder changes, so fewer failures are first seen at the merge gate.
- clodexctl: on a node that has no access token set, a command with no context selected now talks to the Clodex running on that machine instead of failing with 'no context selected'.

## 5.220.0 — 2026-11-28

- Restart: while a restart is waiting for the host to go quiet, new tickets are no longer started on that host; they start when the restart happens or the wait ends. A wait that holds new tickets lasts up to 45 minutes, and after one that ends without a restart the host cannot be held again for the same length of time.

## 5.219.0 — 2026-11-28

- Context clear and reload: a message that cannot be kept while an agent restarts is now reported to its sender as not delivered, a restored hold that never completes is reported instead of holding messages silently, and the clearing mark stays on the agent's row through a compact.
- Headless nodes: when the system kills one runaway child process for using too much memory, the Clodex service now keeps running instead of restarting and stopping every agent on the host. Nodes deployed before this release need a `clodexctl upgrade` or a redeploy (both rewrite the installed unit), or for a hand-installed unit the `OOMPolicy=continue` drop-in in peering/README.md, to get the setting.
- Restart: a restart that is waiting for the host to go quiet is now shown in the agent list with who asked for it and what it is waiting on, and a restart dropped after 30 minutes names the agents and jobs that kept the host busy.

## 5.218.0 — 2026-11-28

- Context clear and reload: messages that arrive while an agent is clearing or reloading its conversation now wait for the new one. Before, a message could be typed into the conversation being cleared, which then acted on it before the fresh conversation repeated the work, and on a reload it could be lost. A clear or reload that does not complete is shown on the agent's row and keeps the messages. Messages held for the new conversation are no longer picked up early by the agent's own mail hook, and a message or ticket notice sent in the moment an agent is being restarted for a reload now waits for it instead of failing with 'no such agent'.

## 5.217.0 — 2026-11-28

- Messages: when a message to a long-idle agent is held for its next turn, the sender is now told how many are waiting and for how long, and `[agent:who]` shows the count. A new setting, off by default, delivers waiting messages once the oldest has waited a set number of hours, waking each idle agent at most once until you interact with it.
- Messages and test runners: the notice that a message is waiting for an idle agent now gives the count and age when sender and receiver are on the same machine too; and Preferences says that a runner's box options do not affect jobs run without a box.
- Test runners: a box that cannot start because a runner owner's option names a device that does not exist is now reported as a runner problem; it was shown as a run with no summary.

## 5.216.0 — 2026-11-28

- Test runners: a node stopped by a signal now says which of the jobs it cuts are runs it sent to other machines; a hand's test run whose output could not be read reports the totals the runner recorded instead of 'no TOTALS line'; and a restart removes job directories a previous quit left half-removed.
- Test runners: the owner of a runner can add its own options to how its test boxes start — for example passing a GPU device into the box — in Preferences or with `clodexctl patch testjobs --box-arg`. The options stay on that machine: other machines see only a label and a fingerprint, a run on such a box is marked as customised, and a box that cannot start because of them is reported as a runner problem, not a test failure.

## 5.215.0 — 2026-11-28

- Team tickets: a ticket no longer escalates at verify with "the branch was rebased or reset" when it was not. The recorded base could be a merge that landed on the trunk in the instant the ticket's branch was being created; it is now always the commit the branch was created from.
- Test runners: after a restart, a run that had been retried is closed with the result of its last attempt, not asked about its first one; and the restart and quit messages now say when the jobs they wait for are runs this machine sent elsewhere.

## 5.214.0 — 2026-11-28

- Test runners: `clodexctl get offers` shows a SLOTS column, the number of test jobs a node runs at once, next to BOXES; the two were unrelated and only BOXES was shown.
- Test runners: a run on the source machine now names the team env variables it did not apply (reserved names such as PATH), in the run's digest and ledger row, instead of dropping them in silence.
- Preferences: the test runner section has a control for whether a team's exclusive jobs may take the whole runner; before, an owner could change it only through the API.
- Test runners: when a finished run's output cannot be read from the runner, the run keeps the runner's own verdict and counts (marked as such) instead of ending as unknown and holding the ticket; reading the output now retries for as long as polling does.
- Test runners: a node no longer freezes for seconds (up to a minute with a large job directory) after a box job ends; the job directory is now removed in the background. The freeze could make a source lose a finished run's output and hold its ticket.
- Test runners: restarting the app no longer forgets a run it had on another machine. A queued restart now waits for such runs, and at startup every run the previous process left open is closed in the ledger with what the runner recorded, or cancelled on the runner if it was still going.
- Team tickets: a verify held on the queue budget now retries by queueing on the runner in turn. Before, it waited to catch the runner fully idle, which a busy single-slot runner never is, so held tickets sat with no attempt while newer verifies ran. The board and the stall notice now say whether a retry is waiting to be admitted, queued or running.

## 5.213.0 — 2026-11-28

- Test runners: the record of a hand's named test run now lists the files it named, not only how many.
- Test runners: a team's `env` now also reaches test runs on the source machine (a verify or post-merge suite that falls back home, and a hand's local run), which previously ran without it.
- Test runners: `[agent:team runner verify-env:KEY=VALUE]` and `merge-env:KEY=VALUE` set env for the verify run or the post-merge suite only, as `hand-env:` does for hand runs.
- Sessions: a seat can no longer be named `CLAUDE.local.md`, which the Claude CLI would read as instructions from the shared messages folder.
- Test runners: a shadow run (gate `shadow`, which decides nothing) now waits behind every deciding run and every hand job on a runner, instead of starting ahead of other teams' hand jobs.

## 5.212.0 — 2026-11-28

- Test runners: a job's record now lists every pool member that was considered and why each was not chosen, from the moment the job starts.
- Browser pane: a download larger than the 500 MB limit is now reported to the agent with its size instead of vanishing, and no longer leaves the service unresponsive.
- Browser pane: a static progress meter on a page no longer makes every read say the page is still loading.

## 5.211.0 — 2026-11-27

- Team tickets: a verify held because the test runner was busy now retries by itself when the runner has a free slot, and `queue:` also sets how long a deciding run waits.

## 5.210.0 — 2026-11-27

- Seats: seeding a folder's trust entry now takes the Claude CLI's own config lock, so a running CLI no longer overwrites it and a new seat does not stop at a trust dialog.
- Test runners: a pool member whose Docker is slow to answer is no longer skipped when a job picks a runner; its box state is answered from a cache.

## 5.209.0 — 2026-11-27

- Security: a seat can no longer be named `.claude`, `CLAUDE.md` or `.mcp.json`, names the Claude CLI reads as configuration inside a trusted messages folder.
- Team tickets: a ticket branch cut before a release no longer files its CHANGELOG line under the released version or stops the merge; the line moves to Unreleased.

## 5.208.0 — 2026-11-27

- Test runners: a job waiting in one pool member's queue moves to another member that is idle and ready.

## 5.207.0 — 2026-11-27

- Test runs: a gate run no longer inherits suite settings from the environment of the process that started it.
- Seats: a ticket seat held at a Claude boot dialog is reported to its team lead at once; when the dialog is for a folder Clodex itself added and its trust entry was lost, the seat is re-seeded and restarted once.
- Browser pane: a page that keeps long-poll channels open or has a ticking element no longer reads as "still busy" on every action; the reply says what was ignored.

## 5.206.0 — 2026-11-27

- Security: a seat import can no longer place configuration files in a seat's messages folder, and that folder is checked before the CLI is told to trust it.
- Test runners: several jobs sent at once no longer pile onto one pool member while another is free; a run's result says when a pool member was skipped and why; removing a member from a pool stops the jobs bound to it.
- Test Box Activity: a job's output now actually appears; the pane called the browser's timers in a way a window refuses, so nothing was ever read.

## 5.205.0 — 2026-11-27

- Browser pane: a download that is refused or lost is reported instead of vanishing, a download that finishes after the action's reply is announced to the agent that started it, and `--to` on a click stays armed until the download starts, your next action, or 120 s, and says so. A navigation the pane blocks right after an agent's action is reported to that agent.
- Browser pane: buttons that share a label are listed with the row they belong to; the prompt names the batched browser tool for bulk work; the docs show quoted flag values.
- clodexctl: `version` prints the client version even when the node cannot be reached.
- Test runs: an `own` run on a branch that changes no test-relevant file runs nothing and says so, instead of running the whole suite.
- Test Box Activity: a job's output opens in view with room to read it, and a read that fails says so instead of showing nothing.

## 5.204.0 — 2026-11-27

- Test boxes: a node's offer now shows the CPUs and memory of its container runtime, which is what its boxes share, with the host's numbers beside it when they differ.
- Test runners: a team can ask that its jobs run alone on a runner: `[agent:team runner exclusive:on]`. The runner starts such a job only when nothing else is running there and starts nothing beside it; other teams' jobs still share the runner's slots at other times. A runner's owner can turn this off with `clodexctl patch testjobs --exclusive ignore`.

## 5.203.0 — 2026-11-27

- Test runners: a team can set how long its hand and shadow test runs wait for a free slot on a runner: `[agent:team runner queue:<minutes>]`, 5 to 120. The defaults stay 15 minutes for hands and 20 for shadow gate runs.
- A hand's named-files run is now marked as such, with its file count, in the run records.
- A team can say where its tests live: `[agent:team test-roots <dir> …]`. A hand's `own` test run then finds the tests for the code it changed in those directories (default `test` and `cli/test`), including ES module tests.

## 5.202.0 — 2026-11-27

- An agent that asks for a restart is no longer told "Clodex restarted" before the restart has happened (seen when the web UI reloaded while the restart was waiting for test jobs); the notice now comes only from the relaunched app.
- Hands can run named test files: `clodex-run-tests` takes `files` (up to 20 test file paths) and runs exactly those, locally or on the team's runner. The project's `scripts/run-tests.js` receives them as arguments, as it does for an `own` run.
- `clodex-run-tests` now treats `*.test.mjs` and `*.test.cjs` as test files, not only `*.test.js`.

## 5.201.0 — 2026-11-27

- Test runners: a hand's test run on a runner now uses the team's box and shares, as gate runs do. Until now it ran directly on the runner's host, so tests that need the box image or a share failed there.

## 5.200.0 — 2026-11-27

- Test runners: a hand's test run can now go to a runner that dials in, so `hands:full` and `hands:all` work for those runners and for mixed pools. A newly added dial-in runner still starts with hands off.
- Test runners: a runner's slot count can be set with `clodexctl` (and by the node's own agent), not only in Preferences. A change waits for running suites to finish.
- Test runners: a team can set how long a test run may take on its runners: `[agent:team runner run:<minutes>]`, 1 to 36, default 21. Until now a suite longer than 21 minutes was always killed on a runner.
- Test runners: a team can give hand test runs extra environment variables that gate runs do not get: `[agent:team runner hand-env:KEY=VALUE]`.
- Test runners: a suite killed at its time limit now reports its last output lines.

## 5.199.0 — 2026-11-26

- Peers: a peer you add now has its own tick, 'Share my agents with this peer', so the peer's agents can see yours in `who` without enabling relay. Relay now covers only the agents of your other peers. Existing peers keep their current behaviour.
- Test runners: a box image no suite has used for 14 days is removed from the runner, so changed box definitions no longer pile up on disk. The suite compare log is rotated at 5 MB.
- Test runners: when a runner stops answering after it accepted a suite, the suite is sent once to another runner in the pool instead of waiting out its time budget; with no other runner the ticket falls back or is held after 150 seconds. The notice names both runners.
- Test runners: a hand's test run sent to a runner now picks from the team's pool and moves once to another runner if the first stops answering. It still ends 'result unknown' rather than running locally when no runner can finish it.

## 5.198.0 — 2026-11-24

- Test runners: restarting Clodex on a machine that is running another team's suite now waits for that suite to finish (up to 30 minutes) and accepts no new suite meanwhile; the restart dialog says when one is running.
- Test runners: quitting Clodex while it runs another team's suite now asks first and can wait for the suite to finish; a headless node's restart waits for it too.
- Test runners: a suite goes to an idle runner before a busy one that still has a free slot, so two suites no longer share one machine while another sits idle.
- Test runners: a suite queued or running for a ticket is cancelled when the ticket is rejected, cancelled or resubmitted, so it no longer holds a runner slot for a result nobody needs.
- Test runners: the activity view now opens the running suite's output by itself, shows finished suites without an extra click, and no longer says "no output yet" while the suite is writing to its error stream.
- `clodexctl restart node` and `clodexctl upgrade` refuse while the node is running suite jobs for other teams; `--wait` (restart) waits for them and `--cut-jobs` goes ahead. Closing the last window on Linux now asks like Quit does.

## 5.197.0 — 2026-11-23

- Internals tab, clodent seats: a tool call you interrupted is shown as interrupted, not as an error.
- Test runners: when a ticket's suite fails on the runner and the re-run cannot be decided there, the failure stands; a passing run on the lead's own machine no longer overrules it.

## 5.196.0 — 2026-11-23

- Conversation pane, clodent seats: the first prompt of a session and its ticket card are no longer dropped when the record begins with hook context; tool rows no longer print `null files`, and a `[exit N]` line is read as the exit code.
- clodent seats now get the split Conversation view with the message box, as Claude Code seats do; a reply is no longer shown twice.
- clodent seats now show as busy for the whole turn (from the CLI's prompt-submit and stop hooks), so the busy dot, the Working row and the delivery hold work as they do for Claude Code seats.
- Conversation pane, clodent seats: hook context is ignored wherever it appears in a message, so ticket cards and inbound messages no longer show it (needed for clodent 0.10.0, which writes the prompt first).
- clodent seats: while the agent is working, the Conversation view shows the conversation alone, so streamed text no longer appears twice.
- A message delivered to a clodent seat while you are typing there now waits, as it does for Claude Code seats, instead of clearing your draft.

## 5.195.0 — 2026-11-23

- A dial-in test runner now opens a new connection for each claim and each answer instead of reusing an idle one, which under load could already have been closed by the lead. A failed request to a peer now logs whether it went out on a reused connection.
- Suite comparison rows now record outcome agreement, count agreement and failing-test agreement separately. A team whose runner deliberately runs more tests than its home suite can now see that both runs passed instead of a permanent `agree: false`.
- When a team's box run falls back to the home suite, the result now records a machine-readable cause (`fallbackCode`, `fallbackClass`) beside the reason text. Nothing reads it yet.
- Each ticket now records which suite decided its verify run and its post-merge run (box or home, the runner, the tree, and why the box did not decide when it did not). Nothing displays it yet.
- `[agent:team runner fallback:hold]`: under gate:on, a ticket whose box run cannot decide (runner away, no image, limit hit) is held instead of being verified on the home suite. `[agent:task verify <id>]` tries the box again. The default (`fallback:home`) is unchanged, and post-merge runs still fall back to home.
- A ticket held by `fallback:hold` now shows its reason on the board and in `[agent:task list]`, is counted as held in `[agent:team runner]`, and is verified on the home suite if the team's runner is removed.
- Under `fallback:hold`, a ticket held because the runner was unreachable, restarting or mid-build is verified on the box again automatically once the runner can take it (up to 6 tries, 1 to 15 minutes apart, one at a time per team). Other holds still wait for `[agent:task verify <id>]`.
- `[agent:task verify <id> home] <reason>`: a lead can send one ticket held by `fallback:hold` through the home suite instead. The reason is required and recorded, the authorisation covers one run of the commit it was given for, and the notices say the ticket passed at home and why.

## 5.194.0 — 2026-11-23

- A reviewer's verdict written on a single line (`VERDICT: ACCEPT — MUST-FIX: (none) — NITS: …`) now merges. Before, the loop read "(none) —" as one must-fix and escalated the merge.
- A dial-in test runner now resends an answer the lead's machine failed to receive, for as long as the lead is still waiting for it. Before, one dropped connection threw the answer away and the lead waited out the whole call.
- The host now logs `main process blocked for N ms` when its main process could not run for over a second. A peer that reports hang-ups or timeouts from this machine can be matched against those lines.
- A dial-in test runner that is still answering the lead's calls is no longer treated as detached when its claim requests fail for a while. Before, 45 seconds of failed claims during a long job made the lead discard that job's result.

## 5.193.0 — 2026-11-23

- A test runner can build a team's box image itself (Preferences ▸ Test runner ▸ Build box images that teams ask for, off by default): the first job that needs a missing image triggers one build, and a failed build falls back to the team's own suite.
- Preferences ▸ Test boxes now has a single Apply for the test runner and the offer, and Save applies them too. Before, each block had its own Apply, and the runner's sat beside the image field, so the runner setting was easy to lose.
- Automatic box builds: a first build no longer uses up the gate's wait for the result, jobs waiting on a build count against the runner's queue limit, and turning builds off stops queued ones.
- A dial-in test runner now retries by itself after a failed claim, runs status polls in their own pool so several long jobs no longer starve submits and each other, and never holds a poll past the time the lead waits for it. The lead logs when a runner's call expires unanswered.
- A test runner's settings can now be changed while it is running jobs. The change is saved at once; the runner finishes its running jobs, starts no new ones meanwhile, and then applies it. Before, the change was refused until the runner was idle, which a busy runner never was.

## 5.192.0 — 2026-11-23

- The idle-session question shows how much memory each idle session holds and how much pausing them frees.
- A team can name several test runners (`[agent:team runner add <peer>]`). Each merge-gate test job goes to an attached runner with a free slot, so tickets verify in parallel across machines.
- A test runner's owner can list named, versioned read-only folders (Preferences ▸ Test runner); a team's box jobs mount them at `.shares/<name>` by naming them in its runner setting, so large untracked test inputs need not be baked into the image or downloaded.

## 5.191.0 — 2026-11-20

- The idle-session question can now turn on automatic pausing: sessions idle past the limit are paused on their own, with a notice, and a row can be marked 'Keep running when idle'. Off unless you choose it; Escape in the question means Not now.

## 5.190.0 — 2026-11-20

- Clodent seats' WebSearch and WebFetch tools (clodent 0.9.0) can be turned off in the seat's tool list, and web searches made through the proxy are now included in cost totals at $0.01 each.
- A clodent seat's tool list now comes from the installed clodent (`clodent --list-tools`, clodent 0.9.1 or later), so new clodent tools show up without a Clodex release; older versions keep the built-in list.

## 5.189.0 — 2026-11-18

- Clodex now asks before idle sessions pile up: when five or more sessions have been idle for more than 48 hours, it offers to pause them. A paused session's process stops, its conversation is kept, and it resumes from its sidebar row. The threshold is in Preferences; 0 turns the question off.

## 5.188.3 — 2026-11-17

- A seat waiting on a Claude Code boot dialog now shows as blocked, messages to it are held instead of typed into the dialog, and an undelivered spec names the dialog as the cause.

## 5.188.2 — 2026-11-17

- A new Claude terminal seat no longer stops at Claude Code 2.1.326's question about trusting an added directory: Clodex now marks the directories it adds as trusted, in the seat's own config directory.

## 5.188.1 — 2026-11-17

- Saving the Peers dialog no longer clears a peer's Relay mesh setting, re-enables a paused peer, or resets its inbox mode.

## 5.188.0 — 2026-11-16

- Archiving a seat from the sidebar asks for confirmation, with a warning when the seat is working, holds an open ticket or leads a team, and the team feed says when a seat was archived by the operator.
- The sidebar no longer reorders sessions under the pointer: rows hold their positions while you hover the list, and the order catches up when the pointer leaves.

## 5.187.0 — 2026-11-16

- Fixed: a test box runner's job ledger records each job's outcome and test totals, and a client retries a failed read of a job's output instead of reporting it unavailable.
- `[agent:team box set file:<path>]` reads a team's box Dockerfile from a file in the team root instead of the message body. A box definition may now be up to 64 KiB.

## 5.186.0 — 2026-11-15

- A test box runner can run several jobs at once: set the slot count in the runner's settings (default 1).
- `[agent:team runner gate:on]`: a team's test box result decides verify and post-merge, and the suite runs at home only when the box cannot answer.

## 5.185.0 — 2026-11-15

- Test Box Activity: open a job to read its output while it runs or after it ends; `clodexctl logs testjob <id>` prints the same from the command line.
- Test box rows show how long a running job has been silent, so a stuck job is visible at a glance.

## 5.184.1 — 2026-11-15

- Fixed: `[agent:who]` on a node that reaches other nodes through a hub now lists Muse and clodent seats, and such seats are reachable by DM through the hub.

## 5.184.0 — 2026-11-13

- A seat whose transcript cannot be read keeps its view tabs and says so, instead of silently showing only the raw screen.
- A Claude seat moved to another folder keeps its conversation view: the tab bar no longer disappears after the move.
- Fixed: a new seat that has not taken a turn no longer shows the unreadable-transcript notice.
- The merge gate's report names the failing tests for any supported test reporter, not only Clodex's own.
- `[agent:team runner]` shows the team's box definition instead of `null` on a runner that picks images by label.
- `clodexctl get testjobs` lists a node's test box jobs: what is running, what is waiting and the most recent results.
- Fixed: a test box runner no longer refuses the next job with 'cleanup not confirmed' when Docker is merely slow to remove the previous container.

## 5.183.0 — 2026-11-13 — The Window menu shows what a node's test boxes are doing

- The Window menu has a Test Boxes section on a node that runs tests for others: the job running in each box and the jobs waiting, with the time each started or began waiting. Test Box Activity… opens the full view with how long each has run or waited and the last ten finished jobs.

## 5.182.0 — 2026-11-13 — One runner node serves several teams' box images; shadow comparisons name failing tests for any reporter

- A test-runner node can serve several teams' box images at once: a team's job names its box definition, and the runner uses the local image labelled `clodex.box=<definition hash>`. `[agent:team box show]` prints the build line with that label. A job naming a definition with no matching image, or with more than one, is refused. A runner with no Box image set serves these named jobs too; a job naming no definition still needs the Box image.

- A shadow comparison now names the failing tests for suites that print `FAIL <name>` or TAP `not ok` lines, not only Clodex's own reporter.

## 5.181.1 — 2026-11-13

- A test job run in a Docker box no longer fails at setup when the project's dependencies contain an Electron `.asar` archive.

## 5.181.0 — 2026-11-13 — Test jobs can run in Docker boxes on a runner node; large repositories can use a remote runner

- The tree sent to a remote test runner is no longer held in memory on the sending side, and a tree larger than the runner accepts is refused as soon as that is known.
- A shadow run whose tree could not be sent is recorded as skipped, not as a disagreement.
- The default size limit for a tree sent to a remote test runner is now 1 GiB (was 256 MiB), so a repository with a long history can use one.
- A node running as a test runner can run each shadow test job in a fresh Docker container built from an image the operator sets in Preferences ▸ Test boxes ▸ Test runner ▸ Box image; a team asks for it with `testRunner.box: true` in its team.json, for shadow runs only. A job asking for a box is refused when the runner has no image, and held while containers of interrupted box jobs are not confirmed cleaned up; comparison records note each half's operating system and architecture, and the runner's image.

## 5.180.0 — 2026-11-12 — Test boxes get their own Preferences group; fixes from the pull-wire proof

- A shadow comparison whose runner disconnects part-way through is now recorded as skipped instead of as a disagreement.
- Preferences has a Test boxes group holding the test runner and the box offer, and both can now be set from the browser view of a headless node.
- Two `[agent:team …]` settings in one reply are no longer collapsed into one when they differ.
- A session whose name matches a built-in sender name (such as a team lead named `clodex`) can now dm an agent on a peer.

## 5.179.0 — 2026-11-12 — A team can use a test runner that connects to it

- A team can now name as its test runner a machine that connects to it, not only one it connects to: `[agent:team runner <name>]` works for a node that dials in and has allowed this one to run jobs. Such a runner is used for shadow comparisons only; when it is not connected the comparison is recorded as skipped.

## 5.178.0 — 2026-11-12 — Stream seats survive an idle clear and a restart; fixes for old git and desktop upgrades

- Upgrading a desktop node that runs from a source checkout no longer removes Electron.
- An offer of test boxes can be widened from visible to runnable for named peers. Off by default; switching it on asks for confirmation and lists the peers. Nothing runs on it yet: the part that lets a peer's jobs reach this machine is not in this release.
- `[agent:team hands]` now reports how often the hand cap parked a ticket in the last week and how long those tickets waited.
- A shadow comparison no longer counts slow-but-passing tests as failures; they are listed separately.
- On a machine whose git is older than 2.48, Clodex no longer rewrites a ticket's worktree pointers in a way that git then deletes; it says which git version is needed.
- A stream seat that was cleared while idle and received nothing since now comes back after a restart; a resume the CLI refuses falls back to a fresh conversation.

## 5.177.1 — 2026-11-12

- Preferences ▸ Offer test boxes can name a node that dials this machine even when it is not in the peer list: nodes that have dialed in are listed, and a name can be typed in.
- A test runner hosted by the desktop app no longer fails to prepare dependencies that contain an Electron archive.

## 5.177.0 — 2026-11-12 — Test-box offers between peers, team box definitions, runner mode in Preferences

- A node can record an offer to host test boxes for named peers (off by default, discovery only).
- `clodexctl create node --import` updates a context whose peer address changed in the app (ssh host or url) instead of skipping it; other settings on the context are kept.
- A team can keep a versioned Dockerfile for its test box (`[agent:team box set|init|show|clear]`); it is checked for form and not built yet.
- Runner mode starts on a macOS node without extra configuration: the work folder, tool search path and locale now have macOS defaults, and a runner that fails to start says why.
- Peers that dial a node offering test boxes see the offer and the node's capabilities (operating system, architecture, cores, memory, container runtime) in its hello; `GET /api/offers` lists the offers a node knows.
- A node announces its test-box offer to the peers it dials and records theirs, so two peered nodes see each other's offers whichever one opened the link.
- Preferences ▸ Test runner turns this machine into a test runner for its peers and keeps the choice across restarts; the environment variables still work and take precedence.
- Preferences ▸ Offer test boxes sets what this machine offers and which peers are shown it; `clodexctl get offers` and the peer info popover show what peers offer.
- A test runner no longer lets a job see a git repository above its own folder, and refuses to start when its work folder is inside a repository; results now record the locale the job ran with (the environment key of an existing runner changes once).

## 5.176.0 — 2026-11-12

- `[agent:team runner gate:shadow]`: the ticket loop's verify and post-merge suites also run on the team's test runner and each pair of results is recorded in `logs/suite-compare.jsonl`; the local run stays the only authority, and `[agent:team runner]` shows the agreement tally.
- The team popover shows the team's test runner (peer, which hand runs go there, shadow mode) with its reachability and agreement tally, and can set it.
- Test runner fixes from the first real run: jobs get short work and temp paths (Unix sockets fit), a dedicated runner works on the suite token alone, the runner reports its image version and commit, and a job can no longer read other repositories' mirrors.
- Test runner: a job can no longer read another repository's dependency cache, and the runner's job store, cache index and ledger now live on the node's data volume so they survive a container replacement.
- Test runner: repository mirrors and the dependency cache now live on their own volume and survive a container replacement, and the runner reconciles its cache index with the disk at start.

## 5.175.0 — 2026-11-12

- A standing clodent stream seat whose idle clear is 10 minutes or less now keeps its one-hour cache for the preamble and uses a five-minute cache for messages, which measured about 10% cheaper on input for such a seat. A template that passes `--message-cache-ttl` keeps its own value.
- Suite snapshot: a module that packs a working tree — commit, tracked changes and untracked files — and rebuilds it elsewhere with a verified tree hash.
- Runner mode (engine): a headless node can queue suite jobs one at a time and run each in a disposable checkout as an unprivileged user with an empty environment; the container image gains the clodex-suite user and its helper.
- Suite-job routes on the peer wire (/api/suite/*, runner mode only) with a token that can do nothing else: CLODEX_SUITE_TOKEN is refused on every other route.
- A team can name a peered node as its test runner: `[agent:team runner <peer>]` and `hands:off|full|all` store the setting and show whether the runner is reachable.
- With a test runner named and `hands:full` or `hands:all`, `clodex-run-tests` runs the suite on the runner and prints the same digest; a run that cannot be completed there reports unknown instead of passing or running locally; `{"local": true}` runs it here. The suite ledger gains `queuedAt` and `where`.

## 5.174.0 — 2026-11-11

- Every test-suite run now leaves a start and an end record in `logs/suite-runs.jsonl` (who ran it, ticket, tree, commit, duration, outcome), so suite load on a host can be measured.

## 5.173.0 — 2026-11-10

- Teams: idle clear is now a per-role option in the Roles panel (off, 15 min to 2 h). It applies to the role's existing seats when saved and to every seat minted for the role. A lead can set it with `[agent:team role-set <role> idle-clear:<minutes|off>]`.
- Teams: a role's account now applies to a seat a lead spawns by name for that role, not only to seats the ticket loop creates. A standing role's account used to be ignored, so a respawned seat could start with no login.
- Deleting a seat removes it from its team's roster at once. Respawning the same name straight afterwards used to land the seat on no team, depending on timing.

## 5.172.1 — 2026-11-10

- Cancelling a ticket now retires its hand and removes its worktree and branch when the branch holds no commits. A branch with commits is kept, and the cancel reply says where.
- A seat restarted from the command line (`clodexctl restart session`, or `patch session … --restart`) keeps its sidebar row. The row used to vanish while the seat kept running, until the page was reloaded or the app restarted. A seat made with `clodexctl create session` now gets its row without a reload too.

## 5.172.0 — 2026-11-10

- A message to an idle Codex, Muse or clodent seat with a cold cache is now delivered at once instead of being dropped. These seats cannot hold a message for their next turn, so holding it only lost it. A seat waiting on a permission dialog still refuses messages.
- New opt-in seat setting: `idleClear: {afterMs}` clears a seat's context once it has sat idle that long with nothing outstanding. The next message lands on a fresh context instead of re-billing a cold history. The seat shows when it was last cleared.

## 5.171.0 — 2026-11-10

- Teams: a lead's ticket dispatch keeps only the plugins and MCP servers the lead itself has, and a lead's template-save keeps flags that only restrict a seat (plan mode, a tool denylist, a read-only sandbox).
- Stream seats (claude and clodent): a compact that fails, for example with nothing to compact, now ends at once instead of holding the seat for five minutes.
- Teams: a lead running with the permission bypass (and no credential sandbox) can grant its own team's exec commands to the seats it spawns and dispatches, without holding them or an operator "may grant" tick.

## 5.170.0 — 2026-11-10

- Sandbox: the team box image installs the clodent CLI, so clodent seats can run inside a box and survive a rebuild.

## 5.169.0 — 2026-11-10

- Team tickets: an accepted ticket's merge now takes the test-suite lock ahead of hands' own suite runs, so merges no longer queue behind a stream of hand runs.
- Browser pane: a handback says "signed in" only when the page shows it (a logout link or account menu); a handback from a 2FA or security-key step now says it is still on a sign-in page.
- Templates: the template editor's exec checklist lists the team's own exec commands when the template's folder is inside a team.
- Teams: the operator can mark exec commands, plugin intents and the permission flag as "may grant" for a lead without granting them to it; the lead's template-save and spawns keep what it holds or may grant, and name anything they strip.

## 5.168.0 — 2026-11-10

- clodent seats: the context bar and context-size reminders use the window clodent reports (1M with a [1m] model, 200k without).
- Team tickets: notices that owe the lead nothing (ACCEPT before its merge, a REWORK already sent to the hand) no longer wake the lead; they arrive with its next turn, or within 30 minutes.
- Teams: a seat a lead spawns from a template inherits the lead's permission posture (--yolo is accepted for --dangerously-skip-permissions), and its permission requests now reach that lead; a template can no longer point a seat at an arbitrary CLODENT_HOME or CLAUDE_CONFIG_DIR.
- Plugins: a manifest seatBin installs a plugin command on seats holding the plugin's intent, with optional env vars pointing at it.
- Browser pane: seats with the browser grant get BROWSER, GH_BROWSER and npm_config_browser pointing at clodex-browse, so gh and other web logins open in the seat's browser pane (profile from CLODEX_BROWSE_SERVICE).
- Seats with the context intent get a context_status tool: tokens used, the real window and how fresh the figure is, answered in the same turn.
- Teams: a lead's spawn keeps the plugin intents the lead itself holds, spawn and template-save replies name any intent or exec command they drop, and a clodent role accepts account:.
- Teams: the app's exec checklists (new seat, a seat's grants, team templates) now list the team's own exec commands, so the operator can grant them to any seat type, clodent included.

## 5.167.0 — 2026-11-10

- Remote accounts: a node whose web GUI is reached through an encrypted tunnel it cannot see (e.g. a container behind ssh) can set CLODEX_WEB_TRUSTED_TRANSPORT=1 to accept API keys; the refusal message now names it.
- Stream seats: a context-size reminder now fires on models with no known window size (assumed 200k), and a cleared conversation no longer reports its old context size until the next turn.
- Team tickets: a seat that works a whole ticket in one long turn is no longer reported as stalled while it is still making requests.
- Team tickets: closed tickets older than 7 days move from the project board to an archive file beside it, so board writes stay fast as history grows; listing, search, history views and reopening a ticket read the archive transparently.
- clodent seats: [agent:context compact] and [agent:context clear] now work, in terminal and stream mode.

## 5.166.0 — 2026-11-10
- Team board: the remaining read-only readers (task list, hand cap, parked-ticket checks, remote ticket rows, rename and unbind guards) share the cached parse, so they no longer re-read the whole board file on each call.
- Team hand prompt: reads a needed function whole instead of in 60-line slices, which were a third of measured hand spend. Team lead prompt: one rule for probe versus scout (does the read need the lead's context). Reaches seats spawned after the upgrade; a team that keeps its own copy of either prompt must resync it.
- Test runner: a full run records each test file's duration in a hidden file, and `scripts/run-tests.js --durations` lists the 25 slowest from the last full run.
- Accounts on a remote node: a window attached to a remote Clodex (or its web page) can now list, add, remove and move accounts on that node, where the panel used to say accounts were unavailable. An API key is accepted only over a local or encrypted connection, and never appears in a reply or log.
- Security: a credential-sandboxed seat's shell commands and file tools can no longer read the API key in another account's `settings.json` under the Clodex data dir. A seat on an API-key account still has its own key in its shell environment.

## 5.165.0 — 2026-11-09
- Sidebar Minimal filter: a group header shows a red count of hidden ephemeral seats that are working (tooltip names them; click shows them), so a node is not mistaken for idle before a reboot.
- Claude Fable 5.2: priced (`$8/$40`, cache read `$0.20`) instead of falling through to the Fable 5.0 row, context nudges at 200k/250k like 5.1, and the `fable` model alias now means 5.2.
- Team hand prompt: the lookup rule now delegates reading the spec did not map (callers, pins, pattern surveys, or a question still open after three reads) instead of triggering on how many files a spec names, which hands never followed.
- Team lead prompt: a new "Who does the work" section routes work by the judgment it needs (scout for bounded lookups, a mid-tier seat for a whole investigation, probe only for reads that need the lead's context) and bans harness subagents and forks on the lead's own model. Reaches leads spawned after the upgrade; a team that keeps its own copy of the lead prompt must resync it.
- Vendored wirescope v0.6.87: the proxy prices Fable 5.2 and Mythos 5.2 (standard and fast mode) and no longer gives dated Fable 5.0 ids the 5.2 rate; Clodex's own fast-mode table gains the Mythos 5.2 row to match.
- Team board: the ticket file is parsed once per change instead of on every session list, activity read and sidebar poll, which removes a 60 to 75 ms main-process stall per call on a large board.
- Team popover: right-clicking a team header shows the popover at once with a loading state instead of after eleven sequential loads, and a second click can no longer race the first.

## 5.164.4 — 2026-11-08

- Web UI: Open on a remote image works inside Clodex's remote-node window (blob: pop-ups from the page's own origin are allowed); when a browser blocks the pop-up, Open falls back to a download and says so.

## 5.164.3 — 2026-11-08

- `[agent:remind on context …]` is now standing: it fires each time the seat's context climbs past the threshold, re-arms when it drops below (after a clear or compact), and survives seat restarts. Arming an identical reminder (same seat, schedule and text) is a no-op instead of a duplicate row, from the intent, the viewer and the remote wire alike.

## 5.164.2 — 2026-11-08

- Reminders viewer: Cancel is available from the web UI too (a peer node's operator reminders could be armed and fired but not removed), and `+ reminder` refuses an exact duplicate of a reminder already armed on that seat.
- Stream seats (`claude -p`): `[agent:context clear]` and `/clear` or `/compact` from the seat controls are sent as their own message. They were joined onto queued text and read as prose, so the clear never happened and later clears were refused as 'already in flight' until the valve dropped the continuation.

## 5.164.1 — 2026-11-08

- Stream seats (`io: stream`, including `claude -p` seats on peer nodes) now report context size to the app: `[agent:remind on context …]`, the sidebar context badge and the ticket loop's context gate work for them, not only for PTY seats.

## 5.164.0 — 2026-11-07

- A ticket that cannot merge cleanly into the trunk is rejected back to its hand at `task done`, with the conflicting paths, before the suite and the reviewer run; a CHANGELOG-only conflict still passes, since the merge resolves it.
- A "Minimal" sidebar filter hides the ticket loop's ephemeral seats (hands, reviewers) so the sidebar shows only the seats you talk to; a hidden seat still appears while it waits on a permission dialog.
- A file shared by a remote seat (`[agent:file view]`, images included) can be opened or saved from its tab: Open shows an image full-window in your browser (other files go to their default app) from a temp copy, Save… writes it where you choose, and both fetch past the 4 MB preview cap in chunks.
- Deploying a node installs clodent beside the claude, codex and muse CLIs (`npm i -g --prefix ~/.local clodent`, best-effort) and prepares `~/.clodent` for its API key; the tool doctor and the New Session gate list clodent with its install command, and a clodent seat refused for a missing or too-old clodent names `npm i -g clodent` instead of a clone-and-link.
- Preferences ▸ Accounts takes an Anthropic API key for an `api` account and writes it to that account's settings.json (0600) — the file clodent and Console-billed claude seats read — so keying a clodent seat is paste-and-go. The key is never shown, logged, sent to a peer, or placed in a seat env.
- Re-sync settings on an account keeps the API key set for it, and never imports one from the default account.

## 5.163.0 — 2026-11-07

- A context-pressure reminder: `[agent:remind on context 150k] text` (or `80%`) delivers the text once when the seat's context passes that size, so a seat can compact or clear itself with its own handoff at a chosen point.

## 5.162.0 — 2026-11-07

- Wire off is editable in the session Edit dialog (local seats): a seat created wire-off can be put on wirescope at its next restart, and the reverse.
- A clodent reviewer honours the reviewer role's account pin (`CLODENT_HOME`), accepts `CLODENT_HOME` from its template env, and keeps the Read/Grep/Glob tool cap as a tool denylist on top of plan mode.
- The ticket loop's suite runs show in the IPC traffic: a `verify: suite running` row after a hand's done, `suite green — spawning reviewer` or `re-measuring` as it goes, and a `post-merge suite running` row before `merged`.
- clodent seats (clodent 0.6.0+) get the seat tool catalog (`run/<seat>/mcp-tools.json`), so Clodex's plugin tools appear as native clodent tools, no MCP layer.
- A clodent seat's native Clodex tool calls (`mcp__clodex__exec`, `term_*`) run as the main agent; they were refused as subagent calls.
- clodent seats take the seat editor's tool and skill toggles: disabled tools become `permissions.deny` rules, and library and plugin skills are listed in the seat's prompt as a `# Clodex skills` catalog of SKILL.md paths the seat reads on demand.

## 5.161.0 — 2026-11-05
- **Security: `--allow-dangerously-skip-permissions` is now a privileged launch flag**, stripped from hand and reviewer templates like `--dangerously-skip-permissions`.
- **The `clay` session type is now `clodent`** (clodent 0.3.0, no alias): it launches with the same argv as a Claude seat, enforces the credential sandbox and tool denies through its settings file, honours `--permission-mode plan` as its read-only cap and `--dangerously-skip-permissions` as bypass, and its permission ask raises the attention badge.
- Fixed: clodex-monitor commands inherit `SSH_AUTH_SOCK` from launchd after a host reboot, so git-over-ssh works inside monitors; a failed credential write no longer leaves an orphan monitor log.
- clodent seats take an account from the create dialog and the session's account menu: the account dir becomes `CLODENT_HOME`, so its `settings.json` (API key, model, cacheTtl) applies to that seat.
- clodent seats can run as stream seats (`io: stream`), with the same permission dialog and interrupt as Claude stream seats; a permission the CLI abandons (`control_cancel_request`) closes its dialog.
- Standing clodent seats (lead, plain) are launched with a one-hour prompt cache; ticket seats keep the five-minute default.
- A clodent seat refuses to launch on clodent older than 0.5.2, naming the version it found.
- clodent seats route through the wire and wirescope like Claude seats: cost, context and the wire toggle appear in the sidebar, with no beta headers added to their requests.
- Sidebar session chips show `D` for clodent seats and `M` for Muse seats (clodent was falling back to Codex's `C`).
- A `~/.clodex/cloud-review.paused` file (first line: the reason) skips the cloud release review, for when the cloud credit is out.

## 5.160.1 — 2026-11-04 — Security: sandboxed seats cannot spawn unsandboxed children; monitor credential off the environment
- **Security: a credential-sandboxed seat can no longer spawn an unsandboxed Codex or Muse child.** An agent spawn whose child type cannot enforce the spawner's `protectCredentials` is refused; only Claude seats enforce the credential sandbox.
- The `clodex-monitor` watcher no longer keeps the agent-socket credential in its process environment; it reads it once at start from a 0600 file, which it then deletes.

## 5.160.0 — 2026-11-04 — Security hardening of seats, spawns and sockets; Clodex hosts clay
- **Security: a credential-sandboxed seat on the default login can no longer read the operator's own `~/.claude/.credentials.json`.** Only minted accounts' credential files were denied; the default account's was write-denied but readable.
- **Security: a message claimed from a peer box's outbox can no longer forge its sender.** Any process on the box could drop a file into the outbox with a `from` of `user` or a bracketed line break and have it delivered to a seat as the operator, a system sender or another seat, close that seat's ticket with its own report, or run sandbox verbs in its name; claimed records are shape-checked on both sides, a malformed sender is delivered as `peer`, and the box now signs every record it enqueues so a file a seat drops into the outbox is never claimed — a defence against senders that cannot read `~/.clodex` (credential-sandboxed seats, other users, peers), not against every same-user process, which can read the outbox key.
- **Security: system-sender names are reserved.** A seat could be spawned as `user`, `ticket-loop` or `permission` and its messages arrived as the operator's or the harness's own, undefused, so a forged verdict or permission relay inside them read as real; every create door now refuses those names, and delivery decides "system sender" only for a name no seat holds.
- **Security: a Codex subagent can no longer act as its seat's main thread by asserting the thread id.** The intent socket took the caller's own `CLODEX_AGENT_ID` as proof, so a prompt-injected subagent could dm, shout or spawn; Codex callers are now subagents unless the wire saw the tool call, like Claude. The wire records no Codex tool calls yet, so a Codex main thread's `clodex-send` is now limited to what a subagent may do; its output intents are unaffected. Also, every remote body route answers 400 to a JSON `null` body instead of a 500 carrying a TypeError.
- **Security: an agent-spawned seat can no longer carry more than its spawner holds, except that tool denies carry only to a Claude or clay child — a Codex or Muse child spawned by a Claude seat with tool or shell denies does not inherit them.** `[agent:spawn template:<path>]` accepted a seat-written file and passed its exec grants, `--settings`/bypass args, MCP servers and wire-off straight to the child, and the child never inherited the spawner's credential sandbox; path templates are now confined to the library and the team's templates dir, grants and MCP servers are intersected with the spawner's own, privileged CLI flags are refused unless the spawner carries them, the credential sandbox, an argv read-only cap and the deny lists are inherited (a clay child holding any deny is refused), and a lead's template-save strips exec grants and those flags like it strips MCP servers.
- **Security: a message delivered to a Codex or Muse seat can no longer break out of its paste and submit itself as the operator, and no sender can place a harness marker at the start of a line.** Control and escape bytes are stripped from every delivery, a multi-line delivery to a seat without bracketed paste is flattened to one line, and every body line after the first from a non-system sender is prefixed with `│`; an unclosed `[agent:exec]` JSON body is also capped on every scan path so one seat cannot pin the engine thread for seconds per turn.
- **Security: the credential sandbox now also denies the per-seat `seat.json` mirror (which carried every seat's environment secrets and no longer does), the per-seat client-token file, minted accounts' credential files, and writes to the autorun files it missed — `~/.zlogin`, `~/.profile`, `~/.bash_login`, `~/.config/fish`, `~/.codex` and the working tree's `.codex`/`.claude` dirs — so a sandboxed seat can neither read another seat's secrets nor plant a command that runs unsandboxed later.** A `seat.json` written by an earlier version keeps its `env` until that seat's record is next saved.
- **Security: a seat's agent socket now authenticates its frames.** Any process of the same user could write a frame to `run/<seat>/agent.sock` with `from: user` or `from: <lead>` and inject an operator-marked message or retire another seat as the lead; frames now carry a per-boot host credential that only Clodex's own scripts receive, and an unauthenticated frame is delivered as `ext:` and can run no verb; the credential file `run/.agent-sock.cred` is now denied by the credential sandbox, so this holds against processes that cannot read `~/.clodex` (credential-sandboxed seats, other users, peers), not against every same-user process.
- **Security: the spawn clamp also refuses the Codex sandbox and approval flags (`--sandbox`, `-s`, `--ask-for-approval`, `-a`, `-c sandbox_mode=…`, `--full-auto`) and Claude's `--allowedTools` / `--disallowedTools` unless the spawner carries the same flag and value.** The first clamp compared long names only, so a short form, a glued short value (`-sdanger-full-access`), a config override, a `--profile`/`-p` or `--yolo` reached the bypass posture; Codex `--profile`/`-p`, `--yolo` and Muse `--sandbox-network`/`--permission-profile`/`--disable-approval`/`--trust-workspace`/`--approval-judge`, Codex `--enable`/`--dangerously-bypass-hook-trust` and Claude `--agents`/`--plugin-dir` are refused the same way, and a template whose `extraArgs` holds a non-string is refused at spawn and dropped at template-save.
- **Security: deleting a team whose manifest failed to load no longer removes whatever sandbox box its `sandbox.json` pointer names.** The pointer's box id is trusted only when it equals `team-<name>`.
- **A short or unrankable draft typed after a longer one no longer stalls that seat's deliveries.** The inject-queue hold taken for the earlier draft's pending hint was kept until the hold cap when the next keystroke could not be ranked; it is released as soon as nothing is armed.
- A monitored command that ignores SIGTERM no longer outlives a "too noisy" or dead-agent shutdown of `clodex-monitor`: the SIGKILL escalation is awaited before exit.
- `scripts/embed-basket.js` keeps the last line for a duplicate id, sweeps stale keys on every run, skips id-less lines, and a dry run reports a vector-space mismatch instead of rewriting the store.
- The plugin library's bundle editor refuses CRLF and non-UTF-8 files the way the Edit tab does, instead of rewriting their line endings or bytes on save.
- The team cost rollup (board header, clodex-team cost) counts each ticket's newest close only, so a reworked ticket no longer adds every earlier round's cumulative spend to the team total.
- Deleting a team now also removes the sandbox box it raised with `[agent:team sandbox up]`, and the confirmation names it; the box used to keep running and a later team of the same name inherited the deleted manifest.
- On a shared root, deleting a team is no longer refused because of the other team's open tickets.
- A dm that reaches an idle Claude/Codex/Muse stream seat while it is being killed, restarted or archived is parked for the next boot instead of being acknowledged and lost with the exiting process.
- A plugin installed from GitHub is read-only in the library drawer, so Update and Remove can no longer delete edits made in the app, and an upstream commit to another plugin in the same repo no longer offers an empty update; a tree edited outside the app is kept aside as `.old-<id>-<nonce>` on Update or Remove, and stale asides no longer show as broken plugins.
- Updating a plugin that has only skills, agents, prompts or templates (no engine or renderer) refreshes its bundle in place when its version changes, instead of demanding a restart and re-flagging it on every rescan.
- The plugin update watch no longer fetches the library every six hours when no plugin was installed from it.
- A Codex or Muse stream seat whose opening handshake fails now raises the handshake attention and keeps its queued dms instead of showing idle and acknowledging every dm into an RPC error; Fork is refused on every Codex or Muse stream seat, which would have put two writers on one transcript.
- A plugin update that bumps a skills pack shipping a stylesheet still asks for a restart, and the plugin Remove and Update notes name the kept copy of a tree edited outside the app.
- A standing seat's cost is booked per session, so a seat re-spawned under the same name, or one whose early sessions aged out of the telemetry file, no longer under-reports its spend on the team ledger.
- A hand's pending permission request (a Bash call the guard did not clear, say) now reaches its lead as a dm carrying the request id and the command, and the lead can answer it with `[agent:permit <seat> <id> allow|deny]` instead of the seat waiting on the operator.
- Re-running `scripts/release.sh` after a run died past the GitHub release (during image publish, prune or the review launch) resumes those steps for the same version instead of cutting a second, empty release.
- A subagent note that cannot be parked on retire is returned to its queue with a `park-failed` receipt instead of vanishing, and a changed context-reminder threshold takes effect on the next poll rather than after the seat's next turn.
- The Bash console no longer loses a command record whose stamp landed behind one already shown (two Bash calls settling together), and a drawer shell that exited on its own no longer gets a delayed SIGKILL that could hit a reused pid.
- Drawer Copy on a Codex, Muse or custom-settings Claude seat now refuses with a reason instead of reporting an attachment as sent that nothing drains; and a voice-fired send that fails disarms the spoken-origin marker, so the next typed message is not labelled as dictated.
- Spoken replies are no longer cut off when an unrelated seat exits or another window closes; only the speaking seat's own exit stops its narration.
- Spoken replies no longer go silent after a bare `[agent:who]`, `[agent:name]` or other body-less intent line; and on Linux the voice controls disable themselves when /dev/snd has no capture device, not just when it is empty.
- A peer terminal pane reconnects on its own after the remote Clodex restarts — an upgrade or restart of an open peer no longer leaves the pane stuck on "is offline" until it is closed and reopened; a revoked or disabled terminal still closes for good.
- **Clodex can host clay as a fourth CLI.** `clay`, the Messages-API CLI that bills a prepaid API credit, is a session type beside Claude, Codex and Muse: it launches in a PTY with Clodex's hooks, statusline and transcript watcher, takes dms through bracketed paste, resumes and forks sessions, and honours the bypass (`--yolo`) and read-only postures. Accounts and the wire proxy for clay follow in a later release.
- A role removal or rename that fails to write `team.json` restores the roster rows it had changed.
- `clodex-run-tests` with `scope: own` no longer runs a test file under a fixture or dot directory as a test.

## 5.159.0 — 2026-11-03 — Security: log-mask masks every secret-named URL query parameter, Edit tab vets and writes one descriptor; memory id trim, dm await on pty seats, board cost breakdown

- **Security: inside a URL, every secret-named query parameter (`client_secret`, `passwd`, `auth`, `x_token`, …) is masked to the next `&`, not just the seven spellings 5.157.0 listed.** A quoted value with a comma tail (`?client_secret="v"a,b`) left `,b` in the log for any name outside that list.
- **Security: the Edit tab vets and writes one open descriptor.** The save re-opened the vetted path by name, so a symlink or a replacement file swapped in between the check and the write could land the content on a file outside the seat's directory; the file is now opened once, vetted through that descriptor, and the name is re-checked against it (device and inode) before the write, so a swapped ancestor, a swapped leaf or a file recreated at the vetted name is refused with "File changed under the editor — reload and retry".
- **A memory unit whose `id` line carries a trailing line break lists under its real id again.** 5.158.0's collapse-on-read left a trailing space on the id, so every pin, update and forget on that unit refused it as invalid.
- **A dm with `await` to a pty seat answers `202 {queued: true}` at once.** The box cannot observe a pty seat's turns, so the wait was silently dropped and the reply was a plain 200 that read as a delivered no-await dm; the 202 now says the message was delivered and no turn will be reported.
- **The ticket board's team total shows its breakdown on hover.** Tickets, review rounds and standing seats are listed with their amounts and counts, so the ledger total reconciles with the per-row hand cost instead of reading as an odd average.

## 5.158.0 — 2026-11-03 — Security: log-mask quoted-value tails, memory pin flags written only for `true`; hand cap ignores finished hands, legacy memory units self-heal

- **Security: a memory unit's `pinned` or `operator_pinned` flag is written back only when its value is the literal `true`.** A file carrying `operator_pinned: 1` (or `yes`, or `true` with a trailing space) read as unpinned but became a real operator pin on its next pin, update or retag, bypassing the operator-pin cap.
- **Security: a secret value that starts with a quote and continues past the closing quote (`client_secret="v"tail`, `--passwd='v'tail`, the same inside a URL query) is now masked to the end of the token.** The log mask stopped at the closing quote and wrote the rest in clear; inside a URL query only the names on the query rule's own list (`token`, `key`, `sig`, `api_key`, `access_token`, `secret`, `password`) were covered, and outside a URL none were. A delimiter (`,` `;` `&` `#` or a closing bracket) still ends the value.
- **A finished hand no longer blocks the hand cap.** One-shot seats left behind by a hand-merged or otherwise kept ticket were still counted as live hands, so new tickets parked at the cap with nobody working; the cap now counts only live, unarchived seats that hold a started ticket not yet accepted. An archived seat is not counted even while its ticket is open, and resuming it does not consult the cap.
- **A memory unit written before 5.157.0 with a NEL, LS or PS line break in its scope, tags or source now keeps that value.** Such breaks are collapsed to one space when the unit is read, so the unit self-heals on its next write. In 5.157.0 a NEL unit threw (`memory unit scope contains a line break`) on every pin, unpin, update and retag, and an LS or PS unit silently lost the value on its first rewrite.

## 5.157.0 — 2026-11-02 — Security: log-mask stalls, seat-import reserved names, memory frontmatter forgery, loopback bind check; Preferences token pin, exec on sleepers, embed-basket dry run

- **Security: the log mask no longer stalls on long `k=v&k=v` lines.** 5.156.0's masker re-scanned every rejected pair to the end of the line, so a 100 KB URL or term-exec line cost over a second of main-process time (27 s at 400 KB); the scan is linear again, and a 100 KB dotted or dashed token, or a run of rejected `x://` scheme candidates, no longer costs seconds either; quoted query values (`?access_token="…"`) stay fully masked.
- **Security: seat import refuses reserved and legacy-claim seat names.** A token holder could stage mail under a `.draining.rehome` name that a later rehome restored into another seat; import now applies the same name check as every other create door.
- **Security: a line break in a memory unit's scope or tags can no longer forge frontmatter.** A plugin or seat could pin a unit as an operator pin by embedding `\n operator_pinned: true` in the scope; such characters are now collapsed on write and refused by the serializer.
- **Security: a bind host like `127.lan.example` no longer counts as loopback.** Only 127/8 literals, `::1` and `localhost` skip the fail-closed token check on the remote port.
- **Preferences says when the phone-access token is pinned by `CLODEX_REMOTE_TOKEN`.** Saving or clearing the token there used to report success while the environment value kept gating the server; the panel now shows the pin and refuses the edit.
- **`clodexctl exec` reaches a sleeping assistant.** The verb looked the seat up in the live list, which omits sleepers, and reported `no such session`; it now resolves the seat directly and waits on a cursor the node stamps, so a clock difference between the two hosts cannot drop or misorder the reply.
- **`embed-basket.js --dry-run` no longer rewrites the vector store.** The preview ran compaction and could truncate the blob on a sidecar mismatch; it now opens the store read-only and reports what a real run would reclaim. An edited basket record now retires its old vector row instead of leaving it live.

## 5.156.0 — 2026-11-02 — Security: log mask catches API/access/private-key spellings; 4 MB images, git ≥2.45 in containers, no CRLF/non-UTF-8 rewrites

- **Security: Clodex's log mask now catches `*_API_KEY`, `*_ACCESS_KEY`, private-key and credential spellings, `x-api-key:` headers and `?api_key=` query strings**, so a term exec or env line carrying one no longer reaches `clodex.log` or `/api/node/logs` in the clear.
- **Images up to 4 MB render inline, including over a remote Clodex.** The file viewer also opens a changed image on the image itself rather than a binary diff, and says so when an image cannot be decoded. A client older than 5.156.0 asking this node for an image over about 750 KB sees `response too large` until it upgrades.
- **The container images ship git 2.45 or newer**, so the partial-clone lazy-fetch guard from 5.155.0 is active in the box and web images too (a box provisioned by `clodex-deploy.sh` keeps its distro git).
- **A respawned seat no longer gets its operator pins delivered twice.** Memory-load state is reset at every non-resume spawn, so the first turn's digest and the late-directive path agree on what the seat already holds.
- **A memory hint no longer arms for a draft you already discarded.** A rank still running when the draft is cleared, replaced, submitted or the seat forgotten is dropped instead of registering the stale hint.
- **The Edit tab refuses files it would corrupt.** A file with CRLF line endings or bytes that are not UTF-8 opens read-only with the reason shown, instead of saving with every line ending rewritten or each invalid byte replaced.

## 5.155.0 — 2026-11-02 — Security: repo-planted alternateRefsCommand and partial-clone lazy fetches; the file viewer shows images

- **Security: Clodex-side git also ignores a repo-planted `core.alternateRefsCommand`, and on git 2.45 or newer never lazily fetches missing objects in a partial clone (`--no-lazy-fetch`)**, so a `remote.<name>.uploadpack` planted in `.git/config` no longer runs in the app process from a `diff`, `log` or `status` either (5.154.0 covered only fetch, pull and ls-remote), and a command planted in `core.alternateRefsCommand` no longer runs from a Workbench fetch. In a partial clone, Clodex's own checkout, Workbench pull and branch switch, ticket-worktree creation, ticket merge and diffs now fail on objects not yet downloaded — check out or diff the files once outside Clodex so the objects are downloaded, or use a full clone.
- **The file viewer shows images.** `[agent:file view]` and the side-pane file tab render PNG, JPEG, GIF and WebP inline (up to 720 KB) on the desktop, in the web host and over a remote Clodex, where "use Open" was no option. The `filePeek` wire query returns such an image whole, as base64 `content` with `image` set to its media type, ignoring `offset` and `length`.

## 5.154.0 — 2026-11-02 — Security: credential sandbox covers the app data dir; Clodex-side git ignores repo-planted commands

- **Security: a credential-protected seat can no longer read Clodex's own token and secret stores or rewrite its spawn environment.** The sandbox now denies reads of the app data dir's remote token, peer tokens, env scopes, session env, held-request files and box tokens, and denies every write under that dir, or, when Clodex's data dir sits inside it, writes to `env-override.env`, `remote.env` and the env-scope, session and UI-settings stores, so a seat cannot lift the remote API token or plant variables (such as BASH_ENV) that every later seat would inherit.
- **Security: Clodex's own git calls no longer run fsmonitor, hook, diff or filter commands planted in a seat's repo.** Git calls Clodex makes in a seat's working tree (file diffs, branch lists, Workbench status and diffs) now turn off fsmonitor, external diff, textconv and clean/smudge filters defined in the repo's own config (a global git-lfs filter keeps working; a global `diff.external` or textconv driver is also skipped for these calls), and do not recurse into nested repositories or submodules for status, diff, fetch, push and review diffs (a Workbench stage that names a submodule path itself is the one call that still consults the nested repo; elsewhere a submodule's own filters, hooks and config are not consulted; Workbench status no longer lists a submodule as changed, whether it has new commits or local edits, and uncommitted edits inside a submodule no longer keep a seat's worktree from being removed on delete; a submodule with new or staged commits still does), so a `core.fsmonitor`, `diff.external` or `filter.*.clean` command planted in `.git/config` no longer runs in the app process. The same calls refuse `git://` remotes (so `core.gitProxy` never runs; Fetch and Pull of such a remote fail with "transport 'git' not allowed") and `ext::` remotes, and ignore `gpg.program`, `gpg.x509.program` and `gpg.openpgp.program`, `log.showSignature`, commit and tag signing, repo-local `credential.helper` and `core.askPass`, repo-local merge drivers and a remote's `uploadpack`/`receivepack` (commits Clodex makes are not signed; your global and system credential helpers keep working), and Workbench Fetch fetches each remote in turn, skipping one whose name is also a `remotes.<group>` entry. Repo-local filter drivers set by `git-crypt unlock` or `git lfs install --local` are also ignored for Clodex's own calls, so Workbench staging and ticket-worktree checkout in such repos need the driver in your global config. A credential-protected seat is also denied writes to its repo's `config`, `config.worktree`, `commondir`, `hooks` and `info/attributes` — in the linked worktree, in the main repository it points at, and to the `.git` pointer file itself, from any directory inside the repo — so `git push -u`, `git remote add` and `git config` fail in such a seat, as does `git init` in a directory that is not yet a repo, while committing still works. Clodex's own git calls also pin `core.sshCommand` and `core.hooksPath` to the values in your global or system config (including `includeIf` files); a value set only in a repo's local config is ignored for those calls, so a `GIT_SSH` program is not used by them (`GIT_SSH_COMMAND` still wins). Repo hooks — `.git/hooks` and a repo-local `core.hooksPath` such as husky's — no longer run for Workbench commit, push, pull and checkout or for ticket-worktree checkout; a global or system `core.hooksPath` still does, so put hooks you rely on there, and note that git-lfs's `pre-push` hook is among the skipped ones.
- **Deleting a seat over the wire now cleans up like the desktop does.** `clodexctl delete session` (DELETE /api/sessions/:name) used to kill the process and drop the record but leave the seat's files, parked mail and worktree behind, so a later seat of the same name inherited the old client token and mail. It now runs the same destroy path as Delete Session…, and an archived seat can be deleted over the wire too. When the worktree cannot be removed, the reply now carries `worktreeRemoved: false` with the path and the reason, matching the desktop result. `clodexctl delete session` prints where the worktree was kept and why.

## 5.153.1 — 2026-11-02 — A full disk can no longer truncate a store

- **A full disk can no longer truncate a store.** The atomic file writer behind the JSON stores (tickets board, persistence, memories), the tickets viewer's own copy of it and the hook script's parked-message restore now check that every byte reached the temp file before renaming it over the live one. An out-of-space write used to return a short count that went unchecked, so the cut-off temp file replaced the good board; now it fails loudly and leaves the previous file intact.

## 5.153.0 — 2026-10-29 — Memory viewer writes from the browser

- **Memory viewer writes from the browser.** Adding, editing and pinning a memory now work from the web UI, not only the desktop app; the web surface used to answer "plugin method not available on this surface". Deleting a memory stays desktop-only.

## 5.152.0 — 2026-10-29 — Per-seat profile memory for assistant seats; clodexctl describe session

- `clodexctl describe session X` now returns the seat's capabilities (model, tools, intents, prompts, plugins, exec grant names) and activity (turn count, last turn, pending mail, transcript path) alongside its row, so an assistant-class seat on a remote sandbox can be inspected without attaching. The verb needs a node of this version or later; against an older node it prints the upgrade line instead of the old row-only view. `describe session X -o json` prints the raw body (it used to be a usage error). Exec payloads, env and the MCP server selection stay local-only.
- A per-seat `profile` memory for assistant seats: a 4 KB YAML document with a `game:` section and a `notes:` section, read, merged by key or replaced, and deleted over the peer API (`/api/sessions/<name>/memory/profile`, `clodexctl get|patch|delete session X --subresource profile`), and erased with the seat; assistant rows in `GET /api/sessions` and `GET /api/sessions/<name>` carry `memory: { profile: <bytes>, profileUpdatedAt }`. Memory units, the digest and the memory verbs are unchanged.
- Claude assistant seats see their `profile` memory: the YAML is injected verbatim at every SessionStart after it is written (startup, clear, compact, wake), after the memory digest and before the sleep brief, and a seat whose intent allowlist carries the new `profile` type (the verbs and their grammar line exist only on Claude assistant seats; a saved intent allowlist from before this release starts with `profile` unchecked, so template cards count one more denied intent, which changes nothing outside Claude assistant seats) can amend its own notes with `[agent:profile set <key>] <value>` and `[agent:profile drop <key>]` (written to disk at once; a seat cannot grow its notes past 2 KB inside the 4 KB document, so the game's section can always grow; the `game:` section is unreachable from the seat, and the `memory` verbs stay separately gated); the amend hint under the profile appears only when the seat's allowlist carries `profile`.

## 5.151.0 — 2026-10-28 — Pre-release review on a staging branch; one-line verdicts extracted

- `scripts/pre-release-review.sh` pushes master HEAD to a `staging` branch and runs the cloud reviewer on `<lastTag>..staging` against the `## Unreleased` notes, so a finding is fixed before any version bump, DMG build or image publish; its issue is titled `Pre-release review staging-<sha>: …`. The post-release review is unchanged. A CLEAN pre-release review leaves a marker for the reviewed commit, and `CLODEX_RELEASE_NO_REVIEW=1` skips the post-release review only while HEAD (or, on a resumed release, its parent) is that commit, and never together with a notes-file argument.
- Fixed: a review verdict whose sections all sit on the VERDICT line (`**VERDICT**: REWORK … **MUST-FIX**: … **NITS**: …`) now has its must-fixes extracted and counted (the line is unfolded unless another line carries a MUST-FIX header, so a must-fix written inline with the nits on their own lines is still extracted, while a prose mention of the prior round's must-fixes on the VERDICT line of a normal verdict is not a second header; inline `(1) … (2) …` items are counted as two; a one-line ACCEPT is now gated on its inline MUST-FIX text, so `**VERDICT**: ACCEPT … **MUST-FIX**: <item>` no longer auto-merges and prose like `Prior **MUST-FIX**: all resolved` on the VERDICT line should go on its own line; a REWORK whose reviewer wrote `MUST-FIX: (none)` is told so, not that its must-fixes could not be extracted; a paragraph soft-wrapped onto further lines is still not unfolded); before, the lead's notice said "no must-fixes" and the hand was told the verdict named none. A REWORK whose must-fixes still cannot be extracted now says so in the notice instead of "no must-fixes".
- Erratum (5.150.5): the `time --` bullet said `clodex-send` was "stamped again"; only a `case` opened after `time --` was. `time -- clodex-send x` and `time -p -- clodex-send x` are now stamped, as parse.y's TIMEIGN rule reads.

## 5.150.5 — 2026-10-28 — Bash guard: heredoc `case` lines no longer hide a following command; `time --` accepted again

- **Security:** the Bash deny guard's end-of-input backstop now denies a double-quoted `$(…)` left open by a `case`, including one opened by a heredoc body line that starts with `case` and one whose innermost frame at the end of the command is a nested substitution or backtick; before, `echo "$(cat <<EOF⏎case⏎EOF⏎)"; kill -9 -1` and `echo "$(x;; case) "$(echo ok"; git add -A` both passed. A heredoc line that begins with the word `case` is now refused — rephrase it.
- Fixed: `time -- cmd` inside a double-quoted `$(…)` is accepted again by the Bash deny guard and stamped again by `clodex-send`; 5.150.4 kept the command position after `--` only when it followed `time -p`, which refused a valid bash form.
- Erratum (5.150.4): the bullet saying a commit message written through `cat<<'EOF'` "is no longer refused for mentioning case" described a refusal no released version made; the glued-heredoc exemption landed in the same range as the deny it exempts. Also unstated there: since 5.150.4 any unquoted `case` word inside a double-quoted `$(…)` that is not at a command position is refused — `echo "$(grep case file)"` included — so quote the word or move the substitution out of the double quotes.

## 5.150.4 — 2026-10-28 — Bash guard fails closed on an unplaceable `case`; `time` option regression fixed

- **Security:** the Bash deny guard now refuses a command whose double-quoted `$(…)` or backtick holds a `case` it could not place in bash's grammar, instead of guessing where the substitution ends; unquote the substitution or move the `case` out to run it.
- **Security:** the Bash deny guard and the `clodex-send` segmenter no longer treat a `case` after `time -x` or `time -p -p` as a keyword (a 5.150.3 regression that hid a following `; kill -9 -1`); a `case` that keeps a double-quoted substitution open to the end of the line is refused outright; and a commit message written through `cat<<'EOF'` with no space is no longer refused for mentioning "case".
- Erratum (5.150.3): the Security bullet listed only the reserved-word arms; the same change also counts a `case` after a subshell or `<(`/`>(` opener, after the `)` of a function definition (`f()`, `f ()`, `function f ()`), and after the word that follows `function` or `coproc`.

## 5.150.3 — 2026-10-28 — guard reserved-word fix, three-state branch probe, release.sh pins

- **Security:** inside a double-quoted `$(…)` or backtick, the Bash deny guard and the `clodex-send` segmenter now recognise a `case` after `!`, `time`, `if`/`then`/`else`/`elif`, `while`/`until`/`do` and `coproc`, so a case pattern's `)` can no longer end the substitution early and hide the command behind it.
- Erratum (5.150.2): the "mismatched exec result names the other command with its control bytes stripped" clause described behaviour already in 5.150.1; 5.150.2 only pinned it. Missing from the 5.150.2 notes: `clodexctl deploy --ssm` now fails with "the box is already on the new token, but context <name> was not saved; re-run with --force to rotate" when the context save fails after the token switch; a clodexctl exit now group-kills a dial whose leader already exited; and the ctl-admin sweep's "outcome UNKNOWN" dm carries the computed reason.
- The post-merge red-suite notice says a ticket branch was DELETED only when `refs/heads/<branch>` is really gone and says it could not check when git fails; and an embeddings-store compaction whose blob re-read fails drops its in-memory index so the next access reloads from disk.

## 5.150.2 — 2026-10-28 — guard case-pattern fix, claim look-alikes, nit sweep

- **Security:** the Bash deny guard and the `clodex-send` segmenter no longer let a `case` pattern's `)` or a `#` comment inside a double-quoted `$(…)` end the substitution early, so `echo "$(case x in x) kill -9 -1;; esac)"` is examined like any other command.
- Deleting or renaming seat `a` no longer removes or warns about the pending mail of a seat whose name merely looks like a drain claim (`a.draining.idle.5-ab`), and a drain of mail parked more than ten minutes ago can no longer be mistaken for a stale claim and delivered twice.
- `scripts/release.sh` resume: a failure after a resumed build no longer claims the version bump was rolled back, the DMG step picks the current version's DMG when `dist/` holds an older one, and a failure to keep the release notes now stops the release with a message.
- The embeddings store syncs its blob and sidecar to disk before the compaction renames and adopts a staged sidecar whose rename failed, a blob read error other than a missing file is reported instead of read as empty, and a lead's `task accept` refused mid-merge keeps its note on both veto paths; the red-suite notice names a DELETED branch only when it is really gone.
- The drawer terminal's mark nonce is unset before the operator's own shell startup files run, a replaced seat's old shell can no longer report into the new seat's drawer, and a mismatched exec result names the other command with its control bytes stripped.

## 5.150.1 — 2026-10-28 — quoted command substitution in the Bash guard, stale pending-claim rehome

- **Security:** the Bash deny guard and the `clodex-send` segmenter split on backticks and `$(` inside double quotes too, so `` echo "`kill -9 -1`" `` and `echo "$(git add -A)"` are examined as their own commands; single-quoted and backslash-escaped forms stay literal.
- (5.150.0 notes, corrected) Archiving or sleeping a seat also closes its drawer terminal shell, not only delete and rename; and `clodexctl create node` now refuses a `--token`, `--token-file` or stdin token containing whitespace or control characters (exit 2).
- A pending-mail claim left by a crash is rehomed after ten minutes even when its pid was reused, counts for the spill sweeper and resend-id uniqueness while it waits, and is removed or moved with its seat on delete and rename.

## 5.150.0 — 2026-10-28 — fourth-pass audit: four security fixes, atomic stores, resumable release, parked stream mail

- **Security:** `clodexctl upgrade node` on a helm context whose release name differs from the context name updates that context instead of overwriting (and losing the token of) an unrelated context named after the release; `deploy node --helm` takes `--ctx <name>` to save under a name other than the release.
- **Security:** the drawer shell's OSC 133 marks now carry a per-shell nonce, so a remote shell's own prompt integration (or any program printing those escapes) can no longer end the local command's capture and let a term exec type into the far host with remote commands switched off; a forged command mark no longer reaches the seat's context.
- **Security:** a review verdict that quotes an earlier `VERDICT: ACCEPT` line inside a code block or indented text no longer lands as ACCEPT and auto-merges rework; conflicting or ambiguous verdict lines route the body to the lead instead.
- **Security:** the Bash deny guard treats a backslash-newline as the line continuation bash does and splits on backticks, so `kill -9 \⏎-1` and `git add \⏎-A` are refused like their one-line forms.
- Delete Session and Delete Workspace on a ticket seat wait for its inject queue to settle before removing the worktree, so a dm re-parked at the seat's death no longer lands in a pending dir nothing drains.
- The legacy claim-shape seat-name reservation (`.resend.*`, `*.draining.<kind>.<pid>`) is case-insensitive like `.claims`.
- `clodexctl undeploy node` (helm and docker) removes only the contexts that point at the torn-down release or container, so a same-named context for another node keeps its token.
- The embeddings store truncates a torn tail left by a crash mid-append instead of appending after it, and a crash during compaction can no longer leave the index pointing into another record's vector.
- A memory unit is written atomically, and a store write that fails mid-way (full disk) no longer leaves a temp file beside the store.
- `shellHostOf` refuses `ssh` with `-o` spellings of the no-shell options (SessionType=none, RequestTTY=no, StdinNull, ForkAfterAuthentication, RemoteCommand) and `-F`, so a remote exec no longer interrupts a far program that is not a shell.
- An SSM `deploy node` saves the context the moment the box reports it switched to the new wire token, so a poll timeout or Ctrl-C after that point no longer leaves a node whose token no context holds; the remote run is capped to the poll budget, and a timeout says whether the token was saved.
- `clodexctl undeploy node --fargate` removes only a context that points at the torn-down stack, like helm and docker.
- A lead's `task accept` while the post-merge suite is still running is refused and keeps the tree and branch, so a red suite can no longer revert a merge whose branch an early accept already deleted.
- A restart whose respawn fails — from Edit Session, a restart whose old process outlives the exit wait, or an agent's context reload — and a Delete Session that keeps a ticket seat's record now leave a failed (or archived) sidebar row with Retry and Forget, instead of a vanished seat whose kept record still holds its name.
- The ctl-admin sweep keeps a context's lock while a dead worker's clodexctl child is still running, so a `kill -9` on the worker no longer lets a second deploy start against the same node mid-run.
- Deleting or renaming a seat now also closes its drawer terminal shell, and a later seat with the same name gets a fresh shell instead of inheriting the old scrollback, cwd and late command results.
- A dm queued for a Codex, Muse or stream-mode Claude seat that is mid-turn is parked to its pending mail when the seat restarts, is renamed, quits or crashes, instead of being dropped; a resend or urgent copy keeps its id until the seat has actually received it.

## 5.149.0 — 2026-10-28 — clodexctl reaps its tunnel on exit, create node takes a token file, worktree-safe workspace deletes

- **Security:** `clodexctl` now reaps its tunnel child and any helm token tempdir on Ctrl-C, SIGTERM or a closed terminal, instead of leaving an authenticated forward on a loopback port and token files on disk; `attach` and `logs -f` also handle SIGHUP.
- Delete Workspace keeps a ticket worktree that has uncommitted work (or cannot be inspected) and lists it, instead of force-removing it; the confirm dialog now says which worktrees it removes.
- The ✕ forget on an archived ticket-seat row refuses when the seat's worktree holds uncommitted work and otherwise removes the tree and the seat's pending mail, so no worktree is left with nothing pointing at it.
- The `.claims` seat-name reservation is case-insensitive (`.Claims` collided with the claims dir on a case-insensitive disk) and also refuses the legacy claim shapes (`.resend.*`, `*.draining.<kind>.<pid>`) the pending store skips.
- The Files pane's Open button also reveals `.fileloc` and `.inetloc` launchers instead of following them, and refuses an empty path instead of revealing the app's working directory.
- A restart whose old process outlives the exit wait no longer leaves the seat marked as respawning, so its eventual exit frees the hand-cap slot.
- A reminder that fires while a Codex or Muse seat is offline stays in the reminder store and retries when the seat is back, instead of being parked where nothing drains it and deleted.
- The idle and boot drains of parked mail check for a pending turn start before claiming the store, so parked messages keep their resend id, content key and passive flag instead of coming back as one plain active entry.
- A relaunch that reuses the previous process pid (containers) rehomes the claims that launch left behind, instead of treating them as live forever.
- Move to Peer: when the commit's reply is lost, Clodex re-sends the commit instead of trusting a session probe, so a seat whose far-side creation was still in flight is no longer respawned locally as well (the conversation no longer forks onto two hosts).
- An SSM `deploy node` / `upgrade node` saves the context with the new wire token as soon as the box switches to it, so a failed verify or Claude-token delivery no longer leaves a context whose token the box rejects.
- `create node` accepts `--token-file FILE` and `--token -` (stdin), so a wire token no longer has to pass through argv.
- A dm or ticket spec waiting in a seat's inject queue is re-parked to `pending/<seat>/` when the seat exits before it was written, instead of being lost; `urgent` no longer deletes the parked copy before the new one is safe.
- A delivery the paste-mode cap re-parks keeps its resend id and content key and no longer raises the "may have been swallowed" notice, so the advised `urgent` resend supersedes it instead of delivering twice.
- Rename, Delete Session and Delete Workspace wait for the seat's inject queue to settle before moving or removing its pending dir, so a late re-park can no longer land in a dir nothing drains.

## 5.148.1 — 2026-10-28 — security fixes for the INSECURE origin gate

- **Security:** `CLODEX_WEB_INSECURE=1` / `CLODEX_REMOTE_INSECURE=1` no longer disable the browser Origin check: a cross-site page is refused again on the stock `docker/web` compose stack (which sets the flag by default), while LAN clients with no Origin or a matching one are served. 5.148.0 had skipped the whole gate under the flag.
- **Security:** under `CLODEX_WEB_INSECURE` / `CLODEX_REMOTE_INSECURE` the Host must now be loopback or an IP literal, so a DNS-rebound hostname is refused on the stock `docker/web` compose stack; a LAN hostname needs a token.
- **Security:** a browser request whose `Origin` differs from its `Host` is refused even when a token is configured, so a page on another loopback port can no longer forge the bodyless `/api/restart`, sleep/wake and inbox POSTs with the `SameSite=Strict` token cookie.
- **Security:** the Files pane's Open button reveals launcher files (`.app`, `.command`, `.sh`, …), directories and executables in Finder instead of launching them; a plain file still opens in its default app.
- A seat whose deletion ends with the seat kept (its worktree could not be removed, its process outlived the wait, or the accept flow kept a dirty tree) now keeps the messages it was holding in its pending mail instead of dropping them, and the "seat deleted" log fires only on a real delete; a tree-less seat deleted during close-out no longer re-parks mail into a removed pending dir.
- `.claims` is refused as a seat name at create, rename and over the peer API, matching the pending-store reservation that already made such a seat undeliverable.
- Corrections to the 5.148.0 notes: the "OS notifications: only the 50 most recent remain clickable" and "Team preflight accepts an exec proposal with no argv" bullets describe changes that shipped in 5.147.0; `undeploy node --docker` now exits 0 and removes the saved context even when the data volume could not be deleted (it says so and names the volume); Move to Peer can still briefly leave a seat on both machines when the peer is still creating it after the 120 s import timeout; and a second `clodex-send` inside one Bash call runs with subagent identity.
- The drawer's Terminal and Console tabs no longer keep typing into or polling a seat that was renamed, archived or removed while it was the only seat; the next active seat gets its own tenants.
- Removing or restarting a seat clears its voice arm/recording state and per-seat caches, so a rebuilt seat of the same name no longer starts "recording" or inherits the old seat's voice mode and console output.
- Renaming a seat carries its unsaved side-pane edits to the new name instead of stranding them under the old one.
- Editing a managed peer's target box (ssh host, cloud target or remote port) stops the old connection and sheds its tabs, wterms and control claims again, instead of re-pointing them onto the new box; only a tunnel respawn to the same destination keeps them.
- Quitting while a ctl command is still dialling its tunnel, or has another command queued behind it, no longer leaves a detached tunnel child holding a local port.
- An exec command whose schema declares an optional property named like an `Object.prototype` member (`constructor`, `toString`) no longer refuses every payload that omits it.
- Edit Session's "Restart session now" keeps the seat's record through the restart and no longer tells the team lead the seat retired (same for a bulk account move).
- Restarting a ticket hand no longer frees a hand-cap slot, so a cap-parked ticket cannot start and push the team one hand over its cap.
- The 5 s SIGKILL fallback after a kill is cancelled once the pty exits, so it can no longer hit a recycled pid.

## 5.148.0 — 2026-10-28 — security fixes from the second cold audit

- **Security:** `CLODEX_WEB_INSECURE=1` / `CLODEX_REMOTE_INSECURE=1` again serve clients that reach a non-loopback bind, which 5.147.0's Host/Origin gate refused; the flag now also skips that gate, as it already skipped the token requirement.
- **Security:** a seat granted a clodexctl exec tier can no longer list every saved context or dial one it was not granted through `get nodes` / `describe node …`; node lines are refused on every seat tier, and `help node` still answers.
- **Security:** the context and cache-bust popovers no longer insert numbers from a peer's reply into the page unescaped; a compromised peer could previously run code in the desktop app or the web surface when the operator opened one of those chips.
- **Security:** a keep-warm ping never carries another account's OAuth token: the hold resolves the seat's `CLAUDE_CONFIG_DIR` from its persisted record, and a session no record owns declines the ping instead of borrowing the default account's bearer.
- **Security:** the ticket loop's ACCEPT merge lands the exact commit the reviewer read: a branch that gained a commit after the review round stops at a new `moved` step instead of merging unreviewed work, and the merge names the reviewed sha rather than the branch ref.
- **Security:** a Claude seat's `main.` identity stamp is accepted only once per tool call the seat's wire tee saw on the main thread, and only while that call is still in flight, so a subagent that reads the seat's env and session id can no longer mint a stamp at will and reach `term_exec`, `term_read` or `exec`; a seat running with the wire off has no privileged MCP/`clodex-send` path (typed intents are unaffected), and the docs now state what the stamp does and does not prove.
- Move to Peer: when the peer accepts the seat but its reply is lost, Clodex now checks the peer before restarting the seat locally, so the seat can no longer end up running on both machines; an unreachable peer leaves the local copy archived instead.
- Shouts claimed from a peer box are stored exactly once even if the claim is retried, and a note that could not be stored stays unread on the box instead of being lost.
- The remote API's JSON endpoints now all require an `application/json` body; 5.147.0 enforced it on three of them.
- OS notifications: only the 50 most recent remain clickable from Notification Center; clicking an older one does nothing.
- Team preflight accepts an exec proposal with no argv instead of reporting it as malformed.
- Deleting a workspace now removes the git worktrees of the ticket seats it held, and keeps a seat archived when its worktree could not be removed, instead of leaving the tree on disk with nothing naming it.
- Deleting sessions.json while Clodex is closed now starts with an empty seat list; the launch snapshot (sessions.json.bak) is used only when sessions.json exists but does not parse.
- Deleting a seat or its workspace no longer re-parks the messages it was holding into its pending mail after its files were removed; they are dropped and logged.
- A seat whose name ends in `.draining.<number>` or contains `.resend.` no longer has its parked mail swept into another seat's mailbox or hidden from resend; mailbox claims now live in a reserved `.claims` directory.
- clodexctl: `undeploy node --docker` now removes only the node's own data volume and lists any other named volume it leaves alone; it used to delete every named volume attached to the container, including ones passed with `--volume`.
- clodexctl: undeploying a Fargate stack on a shared, pre-existing cluster no longer removes the saved contexts of the other stacks on that cluster.
- clodexctl: `port-forward` and `web --port` now fail at once when the chosen local port is already in use, instead of reporting the forward as open on another service.
- A sessions.json that parses but is not a list is now moved aside and the launch snapshot restored, instead of starting with no seats and overwriting the snapshot with the bad file.
- Seats whose workspace record is missing or corrupt now get their workspace re-created at launch, so it appears under Recent Workspaces and its seats restore when opened, instead of staying invisible with their names reserved.
- Memory pins, memory edits and library saves (templates, prompts, agents, skills, exec commands, MCP entries) now write atomically, so a crash mid-save can no longer leave an empty file.
- A hold ended or disarmed while another seat's ping was in flight is no longer pinged from the stale tick snapshot.
- Upstream declines (overload, rate limit, transport, unreadable token) no longer spend a timed hold's ping budget, a `max-pings` stop re-arms on the next turn, and a ping that hangs times out after 30 s instead of wedging every hold.
- `wirescope` telemetry: pruning a seat that left the live map no longer erases its this-launch spend from the persisted lifetime totals.
- Accept teardown stops the seat before judging the tree and deletes the branch only if it still points at the commit judged merged, so a file or commit a hand made during close-out is kept (tree archived, branch kept) instead of force-removed.
- A reply line that starts with an inline code span such as ```` ```bash``` ```` no longer opens a phantom fence that silently swallows every later intent in the turn.
- The terminal tab's zsh shim survives a `~/.zshenv` that sets `ZDOTDIR` (the XDG layout): the hook `.zshrc` still runs and the operator's own rc files are still sourced, and `term exec` refuses with `no-marks` instead of hanging when a shell has never emitted a mark.
- A Codex seat that crashed or was forgotten no longer leaves Clodex's `hooks.json` in place of the operator's: the swap is reconciled at the next launch for every cwd with no live seat.
- The intent socket times out a client that connects and never sends a request, so stalled probes can no longer exhaust its connection slots and answer every real caller `busy`.
- A restart whose respawn fails (CLI missing from PATH, a claimed tree) now leaves a failed row with Retry and Forget instead of a vanished seat whose kept record blocked its name; a stale move-failure entry no longer draws a ghost row on a later restart.
- A reload, wake or account-move respawn keeps the seat's label and fix chip in the sidebar.
- The open-ticket dot survives a seat's restart, rename, move or reattach.

## 5.147.0 — 2026-10-28 — security fixes from the first cold audit

- Security: the web host and the remote API no longer accept requests from other web origins when they run without a token on loopback. A page open in the operator's browser could previously open a WebSocket to the local web host and run commands, or post a message to a seat. Requests now need a loopback Host and, when a browser sends one, a loopback Origin; JSON endpoints require an application/json body.
- Deleting, archiving or forgetting a seat kept warm "Always", or deleting its workspace, now stops its keep-warm pings at once; they used to continue until Clodex was restarted.
- Deleting a workspace no longer removes the saved record of a seat that is running in another workspace, which made that seat disappear at the next restart.
- After Clodex restarts, a seat now gets the "Clodex restarted" notice once instead of two copies in one message.
- Deleting a workspace now also removes the seat files of its running seats, so a new seat reusing one of their names starts clean.
- clodexctl: `get nodes --current --ctx <name>` now refuses a node the contexts file does not know, instead of printing the unknown name as if it were current.
- Reminders viewer: the Cancel button is no longer shown on the web surface, where cancelling is not available and the click only produced an error toast.
- Clicking an OS notification that has been sitting in Notification Center for more than a minute now opens the Inbox again; a change earlier today made such clicks do nothing.
- The Tools popover's Apply no longer drops a tool deny that a lower settings layer has locked, matching what the args dialog and the new-session form already did.
- Sleeping assistants: deleting an assistant now removes all of its conversation transcripts, not only the most recent 20, and the sleeper view shows the full history. Transcripts of assistants built on a CLI other than Claude are reported as untracked rather than silently skipped.
- Ticket auto-merge survives an app relaunch: an ACCEPT queued or mid-merge when Clodex quits is requeued at boot, and a merge whose post-merge suite never finished is escalated to the lead as unverified instead of being left on the trunk unnoticed.
- Sleeping assistants: a message to an assistant that crashed or was stopped without sleeping now resumes its last conversation instead of starting a fresh one with no brief.
- Sleeping assistants: awake time no longer includes the time Clodex itself was not running, which inflated the cost shown for an assistant restored at app launch.
- Accept checks "merged" against the team's trunk, not whatever branch the root checkout happens to be on, so a hand-merge on a side branch no longer passes as merged and a detached root no longer refuses one.
- The loop's close-out after a green merge leaves a one-shot seat in place when it holds another started ticket, instead of killing it mid-turn.
- Sleeping assistants: deleting or forgetting an assistant while a message is waking it no longer leaves a nameless, unkillable row behind that blocked the name until the record was removed by hand. Waking an assistant that was about to sleep now also cancels that sleep.
- Peers reached through an SSH or cloud tunnel keep their attached tabs and persisted attachments across a tunnel drop or re-dial; a tunnel coming back re-points the connection instead of removing and re-adding the peer.
- Exec payload validation no longer accepts inherited property names such as `constructor` or `__proto__` as declared keys.
- Messages held behind a permission dialog are no longer force-typed into the dialog after five minutes, which could answer it; they wait in the seat's pending mail until the dialog closes.
- Messages held while a seat was busy or showing a dialog are re-parked to its pending mail when the seat exits, instead of being lost while the sender was told they were delivered.
- Deploy: the node deploy script no longer leaves ui-settings.json (which holds peer tokens) world-readable while the later steps run or when one of them fails.
- publish-image.sh refuses to publish a version whose tag is not checked out, and moves `:latest` only when publishing the newest tag, so a manual republish can no longer overwrite a released image with newer code.
- Helm: a non-default `--port` now reaches the engine, so the pod goes Ready; the chart also persists the Codex and Muse credential homes across pod reschedules.
- Sandbox: adding or removing a published port no longer rewrites the box's own web and wire ports in compose.yaml, which could drift from the running container and make status and health checks read dead ports.
- Sandbox: deleting a box while Docker is not running is refused and keeps the box listed, instead of dropping it while its restart-always container survives to come back unmanaged.
- Move to Peer: the confirm now lists the session env keys that travel with the seat, and the docs no longer claim session env never crosses the peer wire.
- Keep-warm: a perpetual hold that could not be judged at startup is no longer erased from disk by the next unrelated seat's turn, so it is restored on the following launch.
- Restarting a seat no longer tells its team lead the seat retired, and no longer drops its saved entry while the old process is still exiting, so a quit in that window cannot lose the seat.
- Sleeping assistants: a message or reminder that wakes an assistant now replaces its archived sidebar row with the live one.
- Forgetting a saved entry is refused while that seat is still running, instead of deleting the running seat's files from under it.
- Reminders set by a seat no longer fire into a later seat that reuses its name after it was deleted; each reminder is stamped with the seat it belongs to and dropped when that seat is gone.
- A multi-line message re-parked because the seat's paste mode stayed off now drains on its own, instead of waiting for the operator's next turn.

## 5.146.2 — 2026-10-27

- Forking a seat that is kept warm no longer ends the parent's keep-warm hold when the fork starts its own conversation.
- The cloud release review now hands its report back through a git branch, and the release machine opens the GitHub issue itself, so the review no longer stalls without GitHub access or waits for an approval; a review that never reports opens a NO REPORT issue.
- After a fresh restart, or deleting a seat and re-creating it under the same name, the keep-warm menu no longer shows or controls the old conversation's hold.

## 5.146.1 — 2026-10-26
- The cloud release review now opens and closes its issue through GitHub's REST API with `gh api`, the one route a cloud session allows, so it no longer stalls looking for GitHub tools or asking for push access.

- A deleted or renamed seat no longer leaves its keep-warm hold behind: a new seat reusing the name cannot arm the old conversation, and a renamed seat kept warm "Always" keeps its hold visible and stoppable before its first turn.

## 5.146.0 — 2026-10-26
- The release script now launches the post-release cloud review itself, on the default Claude login, so every release gets reviewed without a manual step; findings arrive as one GitHub issue.
- The release-review notice a Clodex lead gets after an upgrade now points at the cloud review the release script launched, instead of asking the lead to run a local review.
- The cloud release review now runs unattended and always leaves a GitHub issue: findings stay open, and a clean review opens and closes a CLEAN issue, so a missing issue means the review failed.
- Saving a template or session no longer drops a tool you denied when a lower settings layer also locks that tool off; the deny survives if that layer later changes.
- A session create whose client token could not be stored now answers `clientToken: false`, so the caller knows to set the token again.
- The ticket loop no longer reverts a merge whose post-merge suite had no failing tests and only tripped the slow-test gate; the merged notice names the slow tests instead.
- After a restart, a seat kept warm "Always" shows its hold and can be stopped from the keep-warm menu before it takes a turn; it used to keep pinging with no Stop option.

## 5.145.1 — 2026-10-26
- In the New Session and template dialogs, changing the CLI type, placement or folder keeps the grants you ticked or unticked, instead of restoring the template's saved ones.
- The slow-test gate no longer fails a green run when more than 12 tests ran slow on a busy machine: it re-times the 12 slowest alone, and if all of them pass, the run passes.
- Forgetting an assistant seat, or purging its workspace, now removes its client token, brief and memory, so a later seat with the same name starts clean. A create without a client token clears any stale one.
- Retrying an exited or failed assistant from the sidebar resumes its conversation again (5.145.0 restarted it fresh). The phone restart route wakes a sleeping assistant properly and respects the awake cap.

## 5.145.0 — 2026-10-26
- Editing a template no longer resets its tool, built-in agent and exec grants to mode defaults when you switch placement or CLI type, choosing "(none)" no longer carries the previous template's grants, and the Tools and Agents popovers keep entries they could not show.
- Assistant-class seats auto-deny permission prompts, are hidden from `[agent:who]` and refuse seat-to-seat dms; the stream cost fold is Claude-only; a ticket with no task dir writes COST.json under the project's tasks dir (all shipped in 5.143.0, unlisted there).
- Phone-access API also gained `GET /api/sessions?state=asleep|all`, a `turn` SSE event, single-flight wake, the `assistant` hello cap, `RESOURCES_VERSION` 3 and 403/503 codes on create (shipped in 5.144.0, unlisted there).
- The release-review notice reaches only the lead of the Clodex source repo, and never fires on a downgrade.
- Assistant seats can act in a game with the game's own client token: set at create (`client.token`) or with `PUT /api/sessions/:name/client-token`, it reaches exec children as `CLODEX_CLIENT_TOKEN` and nowhere else. An exec def marked `proposal` emits a `proposal` event for the player to confirm instead of running.
- With `CLODEX_REMOTE_CREATE=template`, a host also refuses seat import and accepts only assistant templates. The awake cap now applies to local spawns of an assistant template, and a sleeper whose `wakeOn` omits `message` refuses a dm instead of waking.
- The test suite's slow-test gate re-times up to 12 slow tests on their own before failing the run, so a briefly busy machine no longer fails a branch whose tests all pass.
- Restoring an archived assistant seat from the sidebar wakes it properly. An assistant template's `sleep.briefTail` now sets how many turns the sleep brief keeps. Assistant seats can no longer be moved to a peer, or back a ticket or review seat.
- A create whose client token could not be stored now answers with a warning so the game can set it again, and a team-lead create refuses a client token instead of dropping it.

## 5.144.0 — 2026-10-25
- Phone-access API: create from a template, sleep and wake, a dm that waits for the reply, memory export.
- Phone-access API: a dm can carry a correlation ref that comes back on its turn, a sleeping assistant's transcript stays readable, and a reminder can wake an assistant.
- A team lead resumed under a newer Clodex gets a notice naming the release range it owes a cold review for.
- Editing a seat or template no longer drops exec grants, MCP servers, denied builtins or disabled tools that this host's library does not list.
- Assistants ship with a library template (clodex-assistant); a per-template awake cap sleeps the idlest one first and answers 503 at capacity; awake time is accounted on the record; a peered desktop no longer lists assistant seats; CLODEX_REMOTE_CREATE=template limits wire creates to templates.

## 5.143.0 — 2026-10-25

- Dropping or pasting a file onto a seat attaches it in the browser; on the desktop a drop onto a terminal seat still types the path.
- Stream seats keep the CLI's cumulative cost on their record.
- `clodexctl create node --import` registers a sandbox at the wire port Docker actually published, and refreshes a box whose port moved; before, three boxes configured on the same port all imported as the first one.
- Reminders panel: Cancel is desktop-only and All Seats is disabled with no seat selected; the conversation view shows memory remember/forget/pin/unpin; a pasted file item with no readable file falls through to a normal paste.
- clodexctl `get nodes --current` under `--ctx` names that context; attention broadcasts drop the tool preview; an OS notification click restores a minimized window; a reused wirescope window keeps its page title; a refused peer web click keeps the peer's restore slot.
- Assistant-class seats sleep when idle and wake fresh from a brief.

## 5.142.0 — 2026-10-25

- The composer paperclip now takes any file (up to 5, 10 MB each), not only images: it is copied beside the seat's messages and announced as `File: <path>`, which the agent reads with its own tools — from the browser too — on terminal and conversation seats alike.

## 5.141.0 — 2026-10-25

- A team role's template may carry an MCP server list, set only from the app: ticket seats spawned for the role load it, reviewer seats never do, and a lead's `template-save` or `role-set` can neither grant nor revoke one. The team roster's preflight flags a role whose template names an MCP server the library lacks. Muse seats no longer warn about an `sse` entry twice, or when its `platforms` already exclude Muse.

## 5.140.0 — 2026-10-25
- Codex seats take the MCP selection too: Clodex pushes `-c mcp_servers.*` overrides that carry env-var names, never values (aliases and composites are resolved into the seat's environment), disables by name the servers in your `~/.codex/config.toml`, maps `denyTools` to Codex's `disabled_tools`, and labels plugin-bundled servers it cannot control.
- Muse seats take the MCP selection through their per-seat settings file, which replaces your `~/.config/muse` server list for that seat; Codex popover wording now says `disabled_tools` enforcement is unverified.

## 5.139.0 — 2026-10-24
- The ticket loop sets the lead's per-ticket watch itself on every dispatch and rework round (team.json `watchMs`, default 60 min) and drops it when the ticket closes, so leads no longer hand-set reminders that fire stale after the merge; the Reminders panel shows them with a `loop` chip; a round the loop itself sends back re-arms it.

- The Reminders panel gains a Fire button: it delivers a reminder now through the scheduled path (a one-shot is spent, a recurring one keeps its schedule), so an operator can test or force a nudge without waiting.

## 5.138.0 — 2026-10-24

- The shadow log records each injected delivery's written size and the prompt size the CLI's next request carried, so a truncated inbound message is diagnosable after the fact.
- The Reminders panel can add a reminder for any seat; an operator-set reminder fires even when the seat has no remind intent (it arrives as `[<id> <spec>, set by your operator] <text>`) and only the panel can cancel it — e.g. nudge a chat seat to clear its context every hour.
- An exec definition may set `wake: error` (or `never`): a successful run's one-line result rides passively with the seat's next turn instead of waking it, so a chat seat answering through an exec no longer pays a second full-context turn per answer; failures always wake (requested by the avh team).

## 5.137.0 — 2026-10-24

- A peer's web view and a sandbox box's web UI open in their own Clodex window (sandboxed, like the wirescope window) instead of a browser tab; closing the window closes the peer's tunnel.
- Peer web windows reopen after a Clodex restart, at their last position, like workspace windows.
- The preserved suite-failure digest keeps every `FAIL` / `not ok` row and its continuation lines even when the project's runner prints no `Failed tests:` block and the row sat far above the 400-line tail (reported by the avh team).

## 5.136.0 — 2026-10-23

- A library MCP entry may list tools to deny (`denyTools`); a Claude seat that loads the server gets them refused through its permission rules, so a hosted server with no read-only consent scope — Atlassian's, for one — can still go to a seat read-only. The MCP editor now says to leave headers empty for OAuth servers and log in once with /mcp.

## 5.135.0 — 2026-10-23

- Wirescope v0.6.85 vendored: `GET /_costs` (JSON, or `?html=1` for a page) reports historic cost from a durable hourly ledger grouped by a name regex, with saved presets; the ledger backfills once from existing receipts on first boot.
- MCP servers are now a Clodex library: a seat loads only the `~/.clodex/library/mcp` entries you select for it, every Claude seat runs `--strict-mcp-config`, and a notice at each spawn names servers from your Claude config that need importing. `claude_design` is no longer loaded into managed seats (the 'Disable claude_design MCP' preference is gone). Credential-protected seats cannot read any seat's resolved MCP file. Whether servers bundled in CLI plugins are excluded is not yet verified.
- Library ▸ MCP Servers manages entries and imports the ones your Claude config already knows (secrets stay in Preferences ▸ Environment, never in the library); New Session and Edit settings pick a seat's servers (restart applies); the seat hovercard shows the set, and the context popover marks each server built-in, selected, or a leak that reached the seat outside its selection.
- Both seat composers gain a paperclip: pick an image (or several) from disk or the phone's camera roll and it is attached exactly as a pasted one — the fix for browsers that ignore Cmd/Ctrl+V for images. Dropping an image onto a seat now works in the browser too, and a paste the browser strips of its image says so instead of doing nothing.

## 5.134.0 — 2026-10-23

- `clodex-team` and `task-ledger` no longer carry their own copy of the team-by-cwd rule: the host hands the exec its team (`CLODEX_TEAM`), and task-ledger uses the app's resolver (sandboxed teams and worktree checkouts now resolve the same way everywhere).
- Two teams can share one root: `team create … share-root:yes` (or the checkbox in the New Session dialog). Board rows carry their team, a lead dispatches only its own rows, retire is same-team, and merges from both teams queue on the one merge chain. A seat on neither roster sees a read-only, team-labelled board.
- A team can set `done: report` (`[agent:team done report]`, or `done:report` on create): a ticket then closes through a cold review of its task-dir artifacts — snapshotted and hashed, so the verdict binds to one revision — with no suite and no merge; accept archives the seat. The policy is pinned on each ticket when it is filed.

## 5.133.0 — 2026-10-23

- Transcript: a message the operator sends through the API (phone app, a game or script using the dm endpoint) now reads like a typed prompt — full text, markdown, fenced blocks as code; a fence over six lines folds to one line with a chevron. Before, it was clamped to three lines with the fence shown literally.
- Team membership is an explicit roster (`teams/<name>/roster.json`): the loop binds the seats it mints, a lead binds an existing seat with `[agent:team bind <seat> <role>]`, a seat is on one roster at a time, and a seat keeps its team when it moves. Existing teams get their roster synthesised from live seats at first launch.

## 5.132.0 — 2026-10-22

- The browser UI can now send to a stream seat — composer, slash commands, control, permission answers, interrupt and draft — instead of every send bouncing with 'seat:send is local only'.

## 5.131.9 — 2026-10-21

- When a ticket's suite fails and the hand has already been retired, the loop now records a verify hold the lead can re-enter with `task done` after fixing the branch, instead of a done-at-verify ticket that refuses every re-entry as 'checks have not reported yet'.
- The ticket watchdog now says when a hand is waiting on a permission dialog — which dialog, for how long, and that only the operator can answer — and the operator inbox gets one note per dialog on a ticket seat, instead of a 'quiet 31m, wedged or slow' alarm to the lead.
- A team sandbox is now registered as peer `<name>-team` instead of `<name> team`, and an existing spaced label is normalised at startup: a label with a space could not be carried by any `name@origin` address, so seats inside a box could not be answered across a hub and `clodexctl import` skipped the box.
- A reply to `name@origin` now reaches the peer advertised under that origin even when another peer's id or host collides with it, and a hub whose hostname has a space no longer vanishes from every spoke's roster.
- The ticket watchdog's stall alarm now says when a quiet hand is compacting or running a harness subagent, instead of the one 'wedged or slow' verdict for every pending call.
- The ticket watchdog now alarms once when a ticket has sat cap-parked past the stall interval, and a stall alarm counts the dms parked for the quiet seat, so an undelivered message is not read as a wedge.

## 5.131.8 — 2026-10-21

- A reviewer or lead running in stream mode now receives its start line: the parked-active delivery used for the review begin line, the kickstart opener and the review re-nudge had no stream branch, so every loop-spawned stream reviewer sat idle until someone dm'd it by hand.
- Every button, text field, select and textarea in the app now gets the theme's chrome by default — a new control can no longer appear in the browser's grey default look (the Sandbox panel's Advanced fold did).
- The Sandbox panel's Start and Rebuild buttons now save unsaved Limits and Bootstrap editors first (a refusal stops the start), and an unsaved editor marks its Save button with a dot — a rebuild can no longer run with a bootstrap that was typed but never saved.
- Plan quota is now visible before it runs out: the status-bar chip turns on at 80% of any window, the operator inbox gets one note per account when a window crosses 80%, 95% and exhaustion (with the reset time and the seats on that account), team leads with seats on an exhausted account are told once, and keep-warm stops pinging a rate-limited account.
- A Claude seat with credential hardening can no longer retry a command outside the sandbox: a sandboxed command that fails now fails, and the seat reports which restriction it hit, instead of raising a permission dialog that an unattended hand would wait on for hours.
- A dm relayed through a hub from a peer whose label has a space (every `<name> team` sandbox box) can be answered again: the hub's relay roster now advertises that peer under its host or id, the same origin the message's sender line carries, so the far seat no longer sees `(no reply path)`.
- The slash-command list on a Claude seat is back on Claude Code 2.1.304 and later: the CLI added a selection-marker column to its menu, which the list reader did not recognise (issue #11).

## 5.131.7 — 2026-10-20

- Sandbox image: git inside the box no longer fails `git merge` with `fatal: stash failed` on a clean repo under the work volume — the image sets `core.checkStat=minimal` and `core.trustctime=false` system-wide, since virtiofs stat fields never matched git's index. Takes effect on the next sandbox rebuild.
- The Sandbox panel gains an Advanced fold: per-box CPU, memory, pids and shm limits (validated against the Docker VM's figures, applied on the next Start, live usage shown while running) and a platform choice — `linux/amd64` runs a legacy x86 stack under emulation on Apple Silicon. Both are operator-only: an agent's `sandbox status` reports them but cannot change them.
- Sandbox: app ports, limits and platform now survive a save — the settings sanitizer dropped them, so 'Ports saved but not applied: no such service' answered every port added from the panel.
- A message injected into an idle Claude seat that sits in its composer without starting a turn now gets one Enter from Clodex after a few seconds of silence, at any time, not only in the seat's first 20 s after boot; if that still starts no turn the seat is flagged `inject-stuck` on the Requests list and in `[agent:who]`, with the stuck text, instead of waiting for the operator to notice and press Enter by hand.
- Ticket worktrees minted inside a sandbox box now live under `<root>/.clodex-wt/<branch>` on the persisted work bind instead of beside the root on the box's small `/` overlay, which ran out of space on the second ticket; a desktop team can opt in with `[agent:team worktrees in-root]`.
- A team lead inside its sandbox box can now publish its app port itself: `[agent:team sandbox port add 18080 proto:http]` is relayed to the desktop Clodex that owns the box, which applies it with the same rules as the panel and answers with the URL; `sandbox status` works the same way. The box needs the relay grant (on by default when a team starts its own box; Sandbox panel ▸ Advanced).
- A sandbox box can now be provisioned declaratively: `[agent:team sandbox bootstrap packages smbclient mariadb-server]` plus optional `setup` (root, once per image/overlay) and `start` (after the box is healthy, as the box user) scripts, kept in the box's config with a change history, written by the host onto a read-only bind, and run by the image's entrypoint — so packages survive a rebuild and a daemon comes up with the box. A failed setup boots the box degraded (no seats restored, `sandbox status` says why) instead of hiding it; `[agent:team sandbox restart]` re-runs the start hook.
- A team lead inside its sandbox box can now provision the box itself: `[agent:team sandbox bootstrap packages …]` and the `setup`/`start` script bodies are relayed to the desktop Clodex (same validation as the panel; a relayed verb that takes over 60 s answers with a timeout and `sandbox status` shows what applied). A box whose setup failed is brought up without seats and says so; the host waits for a long first setup instead of declaring the box unhealthy. The Sandbox panel's Advanced fold gains a Bootstrap group: packages, both scripts, the change history, the last setup log, and a Start-without-hooks button for recovery.
- A sandbox box now keeps `~/.config` and `~/.codex` across rebuilds, beside `~/.claude`, `~/.clodex` and `~/.local/share` — credentials an agent stores under its config dir no longer vanish when the box is recreated.
- A team can cap its concurrent hands: `[agent:team hands 3]` (or `off`); inside a sandbox box the default is half the box's vCPUs. A `task start` past the cap parks the ticket and starts it automatically when a hand retires — a lead that dispatches ten tickets at once no longer starves its own box.

## 5.131.6 — 2026-10-19

- The sandbox box no longer sends a 'shipped update is being withheld' inbox note for library files the host mounts into it read-only: the seeder skips a destination it cannot write instead of calling it stranded.
- Sandbox boxes can publish app ports: a per-box `ports` list in the Sandbox panel maps a port inside the box to `localhost` on this machine through a stateless gateway that is recreated alone, so adding or removing a port never restarts the box or its seats; collisions are refused by name, all-interfaces exposure is per-mapping and panel-only.
- A team lead on a desktop seat can publish its sandbox's app port by intent: `[agent:team sandbox port add 3000 proto:http]` opens it through the box's gateway and replies with the operator's URL; `port rm` and `port list` complete the set, and `sandbox status` lists published ports. From inside the box the intent is not available yet.

## 5.131.5 — 2026-10-18

- Open requests have one source: a main-side `open-requests` assembly of open permission dialogs and unread shouts, broadcast as `attention:changed`, with `replyToNote` delivering an operator reply to the shouting seat and stamping the note resolved.
- Phone access: `/api/inbox` now carries open permission dialogs and an `open` count, `POST /api/inbox/reply/:id` answers a shout from the phone, an `attention` SSE event tracks dialogs, all under a new `requests` capability; clicking any operator OS notification opens the Requests list.
- The Inbox is now **Requests**: open permission dialogs and unread shouts on top under a timestamped coverage line, reply to a shout from the row, other notes and resolved history folded; the footer badge counts open requests only.

## 5.131.4 — 2026-10-18 — task done body runs to turn end; one suite temp root

- A `[agent:task done]` report no longer needs a closing `[agent:end]`: the body runs to the end of the turn, since nothing follows a done by rule. A turn cut mid-report still refuses to close the ticket, so a partial report never lands.
- Suite scratch directories live under one `$TMPDIR/clodex-suite` root and `scripts/tmp-sweep.sh` reaps that root by age; the 720-entry prefix list and the coverage test that made every new test register its prefix are gone.

## 5.131.3 — 2026-10-18 — nag skips negated and self-describing claims; own-scope CHANGELOG ratchet

- Ticket-claim nag no longer fires on a negated claim ('no ticket filed') or on a sentence describing the nag itself.
- A hand's own-scope test digest runs the CHANGELOG section ratchet, so a bullet under the wrong release heading is caught before review.

## 5.131.2 — 2026-10-18 — the sub intent is always on

- The `sub` intent (message your own subagents) is always on and no longer a checkbox: templates saved before it existed had it silently denied.

## 5.131.1 — 2026-10-17 — exec reply classes, nag clause split, @head snapshot

- Exec tool replies: schema-vetting failures classify as refused and the ctl in-process `run failed` as an error, so the MCP exec loop and the misfire ledger see them.
- Ticket-claim nag splits prose on `?`, `!` and `;` as well as `.`, so a question before a claim no longer hides it.
- Resume snapshot under `trunk @head` names the seat's recorded base branch instead of HEAD.

## 5.131.0 — 2026-10-17 — merge wait names the holding tree; CHANGELOG section ratchet

- The suite fails a branch whose CHANGELOG edit lands outside `## Unreleased` (a bullet appended to an old release section used to ship unnoticed).
- Merge wait: the suite-in-flight message names the tree whose suite holds the lock; a succession of different suites resets the 20-minute budget (hard cap one hour) instead of escalating as one stall.

## 5.130.2 — 2026-10-17 — release pruning keeps media assets

- Release pruning keeps media assets (video, images, captions) attached to old releases; only build binaries expire. The site's demo video had been pruned and 404'd.

## 5.130.1 — 2026-10-17 — thinking row shows on folded conversation turns

- The 🧠 thinking row also shows on a folded conversation turn (a dm or ticket reply the lead answered), between the fold head and its closing prose — on a lead seat almost every turn is folded, so 5.130.0's row was invisible there.

## 5.130.0 — 2026-10-17 — thinking row in conversation mode; `trunk @head` for per-task branches; nag precision

- The filed-nothing nag no longer fires on prose that recounts a past filing (an 'already filed' sentence, 'filed in FOLLOWUPS', a ticket id with a closed verdict) — it fired twice on a status report and once on the explanation of that false positive.
- Conversation mode shows a Claude seat's thinking as a collapsed 🧠 row before its reply (click to expand; `Transcript pane › show thinking` hides it) — the reasoning was always in the seat's transcript, the pane just never rendered it.
- `[agent:team trunk @head]`: each ticket merges back into the branch the team root was on when the ticket started, so an ephemeral hand and a cold reviewer work on a per-task feature branch (a client repo where main is off limits) — until now the loop refused unless the root sat on the team's one fixed trunk.

## 5.129.0 — 2026-10-17 — MCP tool `exec`: granted exec commands answer inline in the same turn
- MCP tool `exec {command, payload}`: a seat runs a granted exec command and gets the dispatcher's reply in the same turn (a clodexctl read, a status check, a short run); a detached run answers a `started` JSON ack and keeps streaming to the conversation; a wait that expires says outcome-unknown, never failed — the intent form cost a turn to send and a turn to read a sub-second lookup. `clodex-send '[agent:exec …]'` (the socket intent form) now also returns the reply inline.

## 5.128.1 — 2026-10-16 — body-less intent fix: thinned stand-in is a runtime note; intent misfire ledger + plugin; filed-nothing nag; ctl fixes
- ctl: a bare `describe node`/`get node` through the ctl exec tiers now reads the context the call was granted for, not the operator's current node; a dm to a bash session says it is a bash session instead of 'Session not found'.
- Intent misfires are recorded: every unclosed or empty body, disabled intent, refused exec payload and bounced verb lands in <userData>/intent-misfires.jsonl with the seat's context size, and the Intent Misfires plugin lists them per seat and kind — the body-less ticket intents of 2026-10-16 were found only when hands came back blocked.
- A lead whose reply says a ticket was filed, rejected or respec'd while the turn carried no such intent (or one with an empty body) is told so in one line — the claim with no verb behind it had cost a stalled ticket an hour.
- A long intent body thinned out of a seat's history is now replaced by a runtime note instead of a bare head plus [agent:end] — the bare shape was a complete, valid, body-less intent, and the lead copied it: 38% of its ticket filings over five days arrived title-only. A copied note is refused with a nag, never applied.

## 5.128.0 — 2026-10-16 — ctl-admin: a granted seat can deploy, upgrade or restart a node; Reminders viewer plugin

- Reminders viewer plugin (Plugins ▸ Manage Plugins…): a workspace-wide table of every reminder the seats have armed — kind, next fire, text, ticket binding — filtered to the selected seat by default, with per-row cancel. Read and cancel only; agents still arm their own.
- A third seeded ctl exec entry, `clodex-ctl-admin`, lets a granted seat deploy, upgrade or restart a node whose context the operator pre-created and listed: the run happens in a detached worker outside the seat with the locator taken from the context record, progress and the result arrive as dms with a redacted log under `~/.clodex/ctl-runs/`, one run per context at a time, and undeploy / delete session switch on only by an operator edit of the entry's verb enum.

## 5.127.0 — 2026-10-16 — clodexctl through exec with on-demand help, a tracked AGENTS.md, opt-in credential sandbox for Claude seats

### Messaging

- `[agent:ctl <ctx>] <line>` runs a clodexctl verb against a named context in the main process; two seeded exec entries (`clodex-ctl-read`, `clodex-ctl-seats`) let the operator grant it per seat with a verb allowlist, and deploy, undeploy, upgrade, input, exec, port-forward and attach are refused in every path.
- The ctl exec entries gain a `help` verb (clodexctl's own usage text, on demand) and lose the bare `nodes` verb; the New Session exec checklist shows each entry's description instead of a bare name for in-process entries.
- A spilled intent's retained head line is the body's whole first line; the 77-char ellipsis cut had taught leads to file tickets with the artifact path cut off.

### Docs

- Project instructions move to a tracked root `AGENTS.md`, read by Claude Code (2.1.277+), Codex and Muse seats alike; the untracked `.claude/CLAUDE.md` never reached worktrees, the box or contributors.

### Sessions

- A template's `protectCredentials` list turns on Claude Code's Bash sandbox for that seat with read denies on the listed credential dirs plus Clodex's own token files and write denies on shell and CLI config; project writes and network stay open, and an unsandboxed retry asks the operator. An approved unsandboxed retry runs that command with no sandbox at all, denied reads included.
- Codex and Muse conversation mode no longer scrapes the screen into the transcript (each redraw had appended the banner, injected context and the last turn again); it reads the rollout like Claude's, and the AGENTS.md/environment context rows Codex files as user messages are dropped.

## 5.126.0 — 2026-10-16 — tickets and hands on a connected peer, operator-written memory directives, the probe intent

### Messaging

- The notice that names a seat's clodex-monitor watches killed by a host restart is sent before their records are removed, and the records survive a failed delivery, so a seat still booting no longer misses it.
- A successful [agent:term read] is shown in the operator's message log like an exec is.
- A dm to name@peer can carry `ref:<token>` on its head line; the ref is minted when absent, named in every parked/held/not-delivered notice, and a repeat of the same ref reaching the peer within 10 minutes is not redelivered, so resending after a timeout is safe.
- `[agent:probe] <question + return shape>` is the research-clone intent (the clone closes with `[agent:probe end] <summary>`, the parent drops it with `[agent:probe cancel]`); the `scratch` verbs still work as aliases, and the in-place cut, marks and rewinds are retired.
- The in-place transcript cut (`scratch mark`, `rewind`, `end replay`, the `.bak` recycle and its cost ledger) is deleted; `[agent:probe]` and the `scratch begin|end|cancel` aliases are the whole surface, and the session context menu loses "scratch mark".
### Teams

- The sandbox up/rebuild reply says "container restarted" rather than "recreated": docker's StartedAt moves on a plain start of a stopped container too, so the old word claimed more than was checked.
- A seat's messages/run link that points at the wrong directory is repointed at spawn, so the seat's allowed directories and inbound-message inlining follow its real files.
- A ticket can be assigned to a seat on a connected peer (`task add name@peer`, `task assign <id> name@peer`); the spec, respecs, rejections and cancellations reach it over the dm wire, and the lead closes it from its own board. The peer must be online with dm federation at assign time.
- A seat on a connected peer closes its ticket with `[agent:task done tN@<board-host>] <report>`; the report crosses the dm wire, the board closes the ticket only if its recorded assignee is that exact seat, and the board's answer comes back to the seat as [agent:task] text.
- A ticket assigned to a seat on the team's sandbox box and started (`task start`, `task add … start`) gets its worktree inside the repo root (`.clodex-wt/<branch>`) with relative git pointers, so the box sees the same tree through its bind mount; the spec names the box path and the board keeps the host path. The stored remote assignee is canonical, so its `task done` matches on both wire paths.
- A ticket worked by a seat on the sandbox box runs the same verify, cold review, suite and merge as a local one, and accept removes its in-root tree and branch; rejections to that seat carry the box path, and its spec warns that `git worktree prune` in the box would delete the tree.
- A ticket closed from the sandbox box with `task done tN@<host>` now reaches the board when the board is the dialing side: the outbox claim round trip kept the report but dropped the task envelope, so the done was discarded as a dm to a seat named "board"; the suite's source scan skips `.clodex-wt/` so an open box ticket's tree does not fail it.

### Plugins

- Memories: the operator can write a directive for an agent from the viewer — saved operator-pinned (cap 3) with `source: operator`, delivered in full at the agent's next conversation — and edit a unit's text in place.
- Memories: a directive written or edited for a live seat is delivered on that seat's next turn and marked loaded, instead of waiting for its next compact; compaction re-seeds the loaded set from the re-served digest.

## 5.125.0 — 2026-10-15

### Messaging

- [agent:term read] [tail N | grep <regex>] (and the term_read MCP tool) returns the agent's own terminal tab's scrollback as plain text — the last N lines (default 50, max 400) or the last 50 lines matching a pattern, capped at 16 KB — so an agent can look at what the operator ran without a copy-paste.
- A seat resumed after a host restart is told, on its first turn, which of its clodex-monitor watches and long exec runs the restart killed, so "is it still running?" is answered truthfully instead of from stale memory; nothing is re-run.
- A seat's allowed directories now include the resolved location of its message and image files (the per-seat messages dir is a symlink into sessions/<seat>/), so a Claude seat running with permissions on no longer stops on an "outside the working directories" dialog the first time a message arrives as a file.
- A spilled message that reaches a seat through its hook is inlined again (up to 10 KB): the hook compared the file against the shared messages dir while every seat's files live under its own session dir, so since the seat layout landed every attached message cost a Read call.
- A single keystroke that answers a CLI dialog (a 1-4 choice, y/n, Esc) no longer counts as an open draft, so deliveries to that seat arrive at once instead of waiting out the 5-minute park cap.
- A dm to name@peer while that configured peer is offline is held and sent when the peer reconnects (up to 10 minutes, 20 per peer), instead of bouncing "offline — try again"; the sender is told it is held, and told again only if it is dropped.

### Teams

- The scratch-begin row and the lead prompt now say the clone shares the parent's context, so the body is the question and the return shape rather than a brief.
- The roster a seat gets at boot lists a role without a live seat on one line, without its brief, so a team with many defined roles no longer bills ~3 KB per seat per turn; the briefs stay in the team's `team.json`.
- docs/recipes/remote-delegation.md: how a lead delegates a bounded task to a seat on a peer Clodex with a delegation id and an exact SHA, and what the repeat and restart drills showed.
- [agent:team sandbox rebuild] always recreates the box's container, and both up and rebuild say whether the container was recreated; sandbox.json's startedAt is the container's real start time, so a rebuild at an unchanged sha no longer claims a fresh start it did not make.

### Wire

- The harness row for `[agent:scratch begin]` now leads with when to open an episode (any question that takes more than two or three lookup calls) before how the clone works; the lead prompt's big-reads rule names scratch first. The row described the mechanism and never the trigger, so seats opened episodes only when the operator asked.

## 5.124.0 — 2026-10-11

### Messaging

- Inbound messages up to 3 KB are delivered inline as text instead of as an attached file; the 4-line attach rule is gone. A Claude seat reads an attached file through the Read tool with a line number per line, which measured 41% larger on the wire and was re-attached after every compact.

### Teams

- The `[ticket MERGED]` notice is one line when the loop closed the ticket out and nothing is flagged; a step owed, a non-tip merge, a slow gate, a CHANGELOG union or an owed/unknown CHANGELOG entry still get the full body.
- Hand prompt: the ticket report cap is a hard 1500 bytes, and a rework report names the must-fixes it closed instead of narrating them.

### Wire

- A spilled intent body in retained history is now the bare intent head followed by `[agent:end]`; the "[Runtime note: …]" stand-in sentences are no longer rendered. A sentence in history is a shape the model can copy; an empty body is not.
- The harness intents block and the spill preference text describe a thinned intent body as the bare head plus `[agent:end]`, matching what the cut now renders.
- Spilled-intent examples: the first two long bodies after a compact now stay expanded for as long as the cache that holds them is warm, instead of being swapped for the newest two after an hour's idle; that swap edited settled turns deep in a warm cache and was the largest avoidable cache-rewrite cost on the lead seat (18 events over ten days).
- Spilled-intent examples are the first two long bodies after a compact, kept in full until the next one; every later body rides as its head line plus `[agent:end]` from its first resend. Before, every long body since the compact stayed in full, which is where the ~36k characters of carried spec text at each compaction peak came from.
- Harness grammar: the RULES line no longer claims list decoration is stripped before intent matching — bullet glyphs are, markdown list markers (`- `, `* `, `1. `) are not and an intent behind one never fires; the spill line names the first two bodies after each compact as the ones kept in full, matching the cut.
- Settings → intent spilling hint says the first two bodies after each compact ride in full and later ones render as the intent head plus `[agent:end]`, matching the cut; it used to say the two newest.
- Grants hint and the MCP docs say what an intent, grant or plugin edit on a running Claude seat costs: the CLI resends its tool roster and the whole prompt cache is rewritten on the next request, so batch such edits or make them before spawning.

## 5.123.0 — 2026-10-11

### Accounts

- The "Claude login expired" notice names the account whose login lapsed and shows the exact command (`CLAUDE_CONFIG_DIR=… claude login` for a non-default account); click the command to copy it. Before, two registered accounts got the same unqualified notice and a bare `claude login` re-logged the healthy default one.

### Seats

- The Bash kill-by-pattern / whole-tree-add guard and the identical-poll guard now fail closed: a guard that cannot start (script or interpreter missing), whose interpreter dies, or that exceeds 15 s blocks the tool call instead of letting it through (Claude Code 2.1.295 `onFailure: "block"`).

### Teams

- Role prompts: the harness intents block says a decision for the operator goes to `shout` through the lead on a team; the lead prompt no longer implies a bare accept cancels a ticket-bound reminder or that a verdict replaces a seat; a duplicated passive-dm sentence is gone from the hand prompt.

### Wire

- Wirescope v0.6.84 vendored: a cache breakpoint lands on the userEmail block right after a standalone CLAUDE.md, and `/_context` files that block under `claudemd` instead of `system`.

## 5.122.0 — 2026-10-10

### Browser

- Snapshots are also pruned when the browser stops for idleness, and an interrupted `--path-only` save leaves no temp file behind.

### Teams

- A team created on a machine with no kit installed now seeds the scout and page-scout roles alongside lead, hand and reviewer; a rework ack on a role-less ticket names the seat's role, not its archived seat name.
- Hand and reviewer prompts: a blocked hand dms its lead urgently and leaves the ticket open (no more silent stops); the reviewer prompt no longer says the lead spawned it; a hand touching the test runner now carries the empty-suite rule; stale self-compact-on-rework text removed.
- Intent manual: the shout row tells a hand or reviewer to route operator-only decisions through its lead; the task-list row no longer repeats what the lead prompt says about add/dup; reload briefings go under the task artifact dir.
- Lead prompt: says a REWORK verdict rejects the ticket itself, that dispatch reminders are ticket-bound, and that only worktree hands commit; six passages that repeated the harness intent manual are cut.

### Sessions

- A seat whose own turn has ended no longer reads as thinking while one of its background subagents is still calling the API, so the envelope flushes parked messages to it instead of refusing with `Seat is mid-turn`.

### Wire

- Billing: Sonnet 5.5 cache reads are priced at $0.10/MTok (0.05x base, the published rate) — receipts were charging the Sonnet 5 rate of $0.20, 2x over.
- Wirescope v0.6.83 vendored (Sonnet 5.5 cache-read repricing upstream; our copy was already corrected).

## 5.121.0 — 2026-10-09

### Teams

- Rejecting a ticket whose one-shot seat was already archived now says so in the ack and points at resume or reassign; the close-out stamps the ticket before archiving the seat, and a failed archive is reported to the lead instead of only logged.
- A branchless accept no longer archives a one-shot seat that is still working another ticket; the seat is archived when its last ticket closes.
- A `scout` role ships with both kits and the stock role set: a one-shot Haiku 5.5 lookup seat that verifies file:line coordinates, call sites and test pins at a named commit and writes one table, for a lead to run before it writes a spec. An existing team adds it with `[agent:team role-add scout prompt:clodex-team-scout template:clodex-team-scout dispatch:spawn] <brief>`.
- A page scout ships as a stock role: `page-scout`, a Haiku 5.5 seat with Read and Write only (no Bash, Grep or Glob) that projects one saved web page onto a ticket's question and writes one file of verbatim cells with line provenance, coverage and notices. Both kits seed it; an existing team adds it with `[agent:team role-add page-scout prompt:clodex-team-page-scout template:clodex-team-page-scout dispatch:spawn] <brief>`.
- `[agent:team role-add scout]` (or any stock role name) with nothing after it now takes the stock definition, as the Roles popover already did; the popover offers scout and page-scout cards when a team lacks them.

### Messaging

- A main agent calling the Clodex MCP `dm` tool now gets its message delivered, with the ack telling it to write the `[agent:dm <seat>]` intent next time instead of a refusal; behind wirescope the tool is removed from main-line requests entirely, so a main agent never sees it and subagents keep it.

### Conversation mode

- A long dm target name on an intent card ellipsizes instead of pushing the time stamp off the row.

### Browser

- `[agent:browser read … --path-only]` saves the page as an identified snapshot, `p-<id>.txt` with `<id>` the first 16 hex of its sha256, written under the plugin's data dir, kept seven days from its last save and outside the 50-file prune, and the reply names the id so a page-scout ticket can be pinned to exact bytes.

## 5.120.0 — 2026-10-08

### Sessions

- A Haiku 5.5 seat is warned at 75k context tokens and told to stop and hand in its work at 100k, where that model's price rises 5x; the warning reaches the loop's ephemeral seats, which the compact nudges deliberately skip.
- The rework gate that swaps a tired ticket seat for a fresh one now reads the seat's model, so a Fable seat is swapped at its 200k line and a Haiku 5.5 seat at its 75k line; it used to apply the 150k default to every model.

### Teams

- The `haiku` model alias (`model:haiku` on a role, `--model haiku`) now resolves to Haiku 5.5 with the 1M context, like the other aliases; it used to name Haiku 4.5.
- A ticket seat (hand, scout, reviewer) is given a two-line roster naming its role and its lead instead of the whole team composition, which it cannot act on and which cost every one of its requests about 2k tokens.
- A one-shot seat that worked in the shared checkout (no ticket branch) is archived as soon as its ticket closes done, instead of staying live until a manual accept; a standing seat is untouched.

## 5.119.0 — 2026-10-08

### Messaging

- The Clodex MCP `dm` tool is for subagents only: a main agent's call is refused with a pointer to the `[agent:dm <seat>]` intent, which dispatches in the same request without an extra API round trip. Subagent dms are unchanged.

### Conversation mode

- A dm card in conversation mode has one layout — head with the target and the time, body wrapped below — whether the message is short or long and whether it was sent mid-turn or at the end of the turn; previously a short dm was clipped onto the head line and the target name could be cut to "Cod…".

### Wire

- The session report panel shows how many of a session's requests were side-calls (title, probe, classifier, auxiliary) beside the request total, read from wirescope's report version 5; an older report renders as before.

## 5.118.0 — 2026-10-08

### Plugins
- A built-in plugin a headless host skips (an unmet `requires`) still reserves its id: installing a library plugin with the same id is refused as before.

### Wire
- Replay treats the `auxiliary` request class as a side-call, matching the live proxy.

### CLI
- The `clodex` name for the intent-sending verb (deprecated in 5.116.0) is removed: only `clodex-send` is materialized under `<registry>/bin/`, a stale `clodex` shim there is deleted at host start, and the hook stamp no longer recognises a bare `clodex` segment.

### Messaging and conversation mode
- The host now verifies a subagent's identity stamp (not only the main agent's) and can name the caller as `<seat>/<name>`, the name its parent gave the Agent tool; a forged or replayed stamp still yields no identity. Groundwork for a subagent `dm` tool.
- Subagents can dm other seats through the Clodex MCP `dm` tool (SendMessage stays off): the recipient sees `<seat>/<name>` and can reply to that name; replies land in the subagent's note queue after its next tool call, prefixed `[dm <nonce> from <seat>]` (the same secret number as the parent's notes, so tool output cannot forge it), and a `<seat>/agent-<id8>` name (a subagent whose parent has not yet learned its name) resolves the same way. Local seats only, never urgent, rate-capped at 10 per minute per subagent; a refused or undelivered dm now reports `refused`/`error` to the MCP log and `clodex-send`'s exit code, and a parked or held one no longer tells the subagent to resend urgent.
- A planted non-file or FIFO under `subq/names/` — even one swapped in mid-read — can no longer stall the host: names are opened non-blocking and checked by fstat before they are read; a subagent named `agent` or `agent-…` is labelled by its id instead. The caller-name dependency is `nameFor`.
- The subagent drain receipt's `bytes` now counts what was delivered (headers included).

## 5.117.0 — 2026-10-07

### Plugins
- plugin-api.md documents `replyWaitMs` and `classifyReply` on `host.intents.register`: how long a tool call waits for a slow verb's first reply (30 s default, 470 s cap) and how a plugin marks a reply refused or errored for `clodex-send`'s exit code and the MCP log.
- A plugin can declare `"requires": ["electron"]` in its manifest. A headless Clodex skips such a plugin entirely: it is absent from Manage Plugins, registers no verb, sends no renderer half to the browser client, and is in no seat's plugin list; the app log notes the skip in one line. A GitHub install of one on a headless host is refused by name. A malformed `requires` is refused like `scope` and `surfaces`.
- The Browser Pane declares it, so a headless host no longer shows a plugin whose every command answered "browser unavailable".

### Wire
- `claude-haiku-5-5` is priced, by prompt length as the API bills it: up to 100k prompt tokens at $0.10/$0.50 per million, above that every category at 5× for the whole request; the receipt's basis says when the long tier applied.
- The CLI's session-title side-call is recognised by its structure (no tools, a JSON-schema output whose only required field is `title`) and, from CLI 2.1.286, by the `auxiliary` request class, so title and other auxiliary calls are no longer counted as turns; `turn.started` and the receipt carry the request class.

## 5.116.0 — 2026-10-07

### CLI
- The intent-sending CLI verb is now `clodex-send`; `clodex` still works for one release and prints a deprecation line on stderr.

### Plugins
- plugin-api.md: the MCP tool section states that a plugin tool always runs under its subagent policy (the per-call identity stamp is for core tools only), that core tool names are reserved, and how the seat's tool catalog is ordered.
### Voice
- A space on an empty prompt in screen mode starts dictation again after a control key (Ctrl-O, Ctrl-L, backspace) or a terminal colour reply: those no longer count as typed text until the next Enter.

## 5.115.0 — 2026-10-07

### Browser pane
- Two browser-pane commands in one reply both run; only an exact repeat is dropped as a duplicate.
- A command queued behind one that failed answers its own caller (a `clodex` CLI or MCP call no longer waits out the reply timeout for a line that never comes), the read digest's `⚠:` line now lists consequential elements whose role has more than one word, and the `frames:` line says `nested (unreadable)` for a nested frame that was empty or could not be read.
- The read digest's ⚠ line lists only elements the pane itself flagged; a page label containing ⚠ no longer puts a row there.
- A `display:contents` `<main>` or `<article>` becomes the read root only when something inside it is painted; one hidden with its ancestor falls back to the body scoring as before.

### MCP
- `term_exec` tool runs one command in the seat's terminal tab and returns its exit code and output; main agent only (per-call hook stamp), seats with the term grant only.

## 5.114.0 — 2026-10-07

### Web host
- The headless web host refuses to serve (503 naming the variable) when it is bound to a non-loopback address with no CLODEX_WEB_TOKEN, the same fail-closed rule the remote route has; CLODEX_WEB_INSECURE=1 overrides it for a container whose port map is the boundary, and the docker compose file sets it.
- The helm chart and the Fargate stack pin the container's web GUI to loopback (CLODEX_WEB_HOST=127.0.0.1), so it is reached only through clodexctl web and never answers in-cluster or on the task ENI.

### Browser pane
- A numbered act on a closed service is refused as "not open" rather than "read first"; a click whose target the page scrolled back out of view says so (`[31] "label" scrolled out of view on np — read again`) instead of calling it gone; and a ⚠ refusal on a nameless control names its kind (`[12] button looks consequential (trading)`) the way the read digest does.
- Reads follow frames two levels deep: a same-origin or srcdoc frame inside an inlined frame is inlined under its own `[frame]` line (frame-mix E's inner "tracking code" text was dropped before), a nested `src=` frame is inlined at that depth and listed by URL below it, and only srcdoc frames a level deeper are still counted as `nested` on the `frames:` line.
- A nested frame the read cannot open (sandboxed or empty) is counted on the frames: line again; a ⚠ refusal on a control whose only name is a multi-word role prints the first word; on a closed service an act queued behind another act is no longer told to read first — it is dropped under the first act's "not open" unless an open is on its way.
- A read whose `<main>` or `<article>` is `display:contents` (no box of its own) is scoped to it instead of falling back to the whole body.

### Messaging and conversation mode
- A delivered message can no longer impersonate a subagent's result: the teammate-message tag the CLI recognises is defanged with a non-breaking hyphen in every body Clodex types into a seat (dm, ticket, file, exec, reminder, sub), so a peer or a pasted file cannot forge a "Teammate finished" row.
- Seats on the streaming transport get the same teammate-message defang as pty seats.
- Conversation mode: a subagent report whose teammate id names no subagent this seat spawned earlier in its transcript is drawn with a warning badge, an `(unverified)` suffix and a tooltip saying so — a pasted `<teammate-message>` no longer passes as a real report.
- A remote dm's `client` tag is dropped (and logged) when it names a live seat or a Clodex system sender, so a user line can no longer be drawn as `via team` or `via <seat>`.
- A note sent to a running subagent with `[agent:sub]` can no longer be lost when it lands while the subagent is draining its queue: notes are one file each and claimed by rename.

### Terminal
- A `[agent:term exec]` sent through the `clodex` CLI (or any socket caller) now returns the command's exit code and output as the reply in the same turn; typed in a turn it still arrives as a `[terminal]` line; a disconnect after the result was accepted loses it (completion unknown, do not retry).

## 5.113.0 — 2026-10-07 — Browser pane, Clodex MCP, subagent identity

### Browser pane
- The operator can open a service window from the pane's Settings, navigate or sign in by hand, and hand it to any agent in the workspace with an instruction — the agent receives one line naming the service and the page and starts with a read; the window has an address bar with back and reload, so the operator and the agent both steer it, and an agent holding a window is told whenever the operator moves it anywhere (no such chatter during a sign-in hold).
- A denylist in Settings — global or per service, host, subdomain, path-prefix and `!` exceptions — refuses matching navigations from the agent, the operator, the page and popups alike.
- Service windows open in the background and never surface on their own — `open --show` or the pane's Show button raises one; agents work in hidden windows (screenshots, requestAnimationFrame and infinite scroll included); `close [service]` closes a service's window (one surfaced with `--show` included) and keeps its sign-in, while `release` only frees the seat's lease, and `release` during a sign-in hold says the operator still has control (and what resumes it) instead of `released`; a browser child exits with its host and no longer crashes when the host vanishes; `open` with the URL inside the bracket says where the URL goes.
- A service can have several windows on one login — `open x:riot <url>` opens a second window on x's cookie store (profile `x`, tab `riot`); every verb takes `x:riot`, the read state and the lease are per tab, element numbers and site notes stay per profile, and `close x` closes every x window while `close x:riot` closes that one; a tab open records the page on the tab, so the profile's last URL, title and "opened as" host change only from its own window (`open` on an open profile refreshes that host); tabs are not restored across restarts while their last URL and title persist under the profile's `tabs` entry, and the README documents tabs and the subagent rules.
- `services` and the read header show the site a window is actually on; `services` lists a profile's open tabs and names a tab's subagent opener, clips each profile to one line of 160 characters and, past the reply cap, keeps whole lines and ends with `+N more` instead of cutting mid-word.
- With several windows open, clicking the status segment opens a compact menu like Clodex's other status-bar menus — one line per window with its site and page title, state, seat and whether it is hidden, plus Show and a Hand over button that unfolds the hand-over form.
- Settings → Browser Pane is laid out in labelled sections (Open a window, Windows, Reads, Denylist) with services in an aligned table — sign-in, window state and actions on one line each, hand-over folded behind Hand over; each row shows the site it was last on and the name carries the full URL as a tooltip; a closed service shows an empty Window cell and offers Open at its last page instead of a Show that did nothing, a Show that fails says why, Show and Hand over fall back to a profile's live tab when its window is closed (the row reads `open · tabs: …`), each profile's open tabs are listed (tabs are never saved), and the Sign-in column no longer spills into the next cell on a narrow panel.
- Settings: Forget login signs a service out without removing it from the list, and a new **Remove** button deletes a service (login, last page, downloads) and offers to delete the site notes for that origin.
- A read lands in the agent's context only when it is small (default ≈1k tokens, set per seat in the pane's Settings, where a seat's attach budget can also be cleared); a larger page comes back as a plain path plus a digest — title, size, what changed (always shown), headings, every ⚠ control with its number (a nameless one shows its kind, `⚠: [12] button`, instead of empty quotes), ads folded into one `⚠ ad` line counted by post with one hint naming every printed `[?]` ad, and a `--filter`/`--page` hint, headings and hint drawn from visible text only — so the agent decides what to open; `--attach` and `--path-only` override either way (the agent prompt names both), screenshots still attach by default, and a cut read's hint names the first heading it hid as a findable prefix (`--filter="…"`).
- A read drops menu and footer text and hides elements that repeated from the previous read of the same site — by what they are, and only in navigation, header, footer and sidebar regions, so a re-read never hides an amount owed in the page body (the header says how many; hidden numbers still click; `read --all` shows everything); it says when the page is still loading, ignores elements parked off-screen or clipped away (the usual hidden-spinner trick), reports a change inside a table as its header row plus the changed row, and prints `new: all (first read)` only on a first read.
- Reads cover more of the page: text inside a form (e-bloc's debt table), `content-visibility:auto` cards (listing sites), open shadow roots for `read --text` and the wall scan, and same-origin and `srcdoc` frames (webmail bodies) inline under a `[frame]` line instead of counted as "not read"; hidden srcdoc frames are not read, nested ones are counted as not read, the `frames:` line lists up to three unread frames, and unread-frame URLs are shown without their query (a sign-in token was landing in transcripts); a short flat page reads its whole body instead of one row; a cloaked post stream (Discourse, posts rendered as divs included) says `posts: 9 (8 not rendered — scroll to load)`; `--main` scopes a read to the column that holds the page's posts — on X the timeline, not the Trending / Who to follow sidebar (a page without a `<main>` landmark still reads its whole feed).
- Hidden content cannot become the read: a `display:none` block is cut from the text and the short-root fallback scores only rendered text, inside inlined frames and open shadow roots too (the frame's and the component's own stylesheets decide) — GitLab's hidden AI-instruction block was being read as the page; a hidden duplicate `<main>` is skipped as the read root; a panel faded by an ancestor's `opacity:0` is not numbered and keeps its text under a `(hidden)` tag (no trailing space) ended by `(end hidden)`, badges under three characters untagged; the read's off-screen clone no longer carries `iframe`/`video`/`audio`/`object`/`embed` twins into the page, and a page reporting an absurd nested-frame count cannot fail the read.
- Dialogs and drawers become the read root: a modal dialog covering a quarter of the viewport is read under a `[dialog]` line (printed only when the dialog text is what was read) even when its text is short, as is one whose page is `aria-hidden` or backdropped without `aria-modal` (Angular Material), and an aria-modal dialog behind a backdrop is read at the lower size floor; a side drawer — `[role=dialog]` or recognised by its geometry (GitLab's work-item panel), fixed or `absolute` inside a relative wrapper, docked to an edge or inset up to 16 px and up to 75 % of the viewport wide, a classic scrollbar tolerated — is a read root like a modal; controls under a modal's backdrop keep their numbers but leave the default read (`read --all` lists them and the head line says how many are hidden under the dialog); a dialog that covers the page without becoming the root puts its own controls (Close, Accept, …) at the head of the element list under a `dialog:` line, so they are on page 1, and `read --all` keeps page order; the README documents the read root (modal, drawer, `--main`).
- Labels and values read better: icon and avatar links are labelled from their alt, handle or test id (avatar links as @handle, X's verified badge as `badge` instead of `avatar`), button-type inputs by their value, a zero-width button label falls back to its title, a nameless button never takes its CSS class as a name, long look-alike labels show their distinguishing tail, text cuts land on word boundaries, Wikipedia reference items read as single bullets, sorted columns show `[sorted ↑]`/`[sorted ↓]` (`[role=columnheader]` grids too) and the current pagination page `[current]`, a bare `Sort` button inside a column header is listed as `<Column>: Sort` (those buttons renumber once), a struck-through old price reads `(was 87,98 Lei)`, superscript cents `89,99`, unread mail rows (attachment chips included) carry `[unread]`, a radio or checkbox hidden behind its label (GOV.UK, Bootstrap custom controls) is listed as the choice with its state, item counts follow the main list's rows, and relative ages show their absolute time (a zone-less title, as on Hacker News, read as UTC with or without an epoch token).
- `read --filter=<s>` lists every hit, paged by `--max`, instead of cutting the text at 1,200 characters (a term deep in a long page is no longer reported as absent), and its marker counts the hits (`== text (12 hits for <s>) ==`) so the agent knows whether `--page=2` holds more; a hit keeps its table row's header, its surrounding block (a list-item match returns only the item), its own row's timestamp (on `|`-separated rows, the adjacent timestamp line), and a real "Showing n of N" count line (one that carries numbers — `Showing off…` is prose); a multi-word `--for`/`--filter` value gets a "quote it" hint, and a service name after the value says "put the service first".
- Element numbers are stable per site: an element keeps its number across pages, reads and Clodex restarts (saved per site; forget also deletes them), keyed on its full label (two documents differing only in a trailing date no longer share one), ignoring volatile query params like cache-busters but not real ones like item ids; it keeps its number when only its own state text or live numbers change — like and view counts, feed posts' counts, ticking prices, sort-button states (`Activate to invert sorting`, and a third `remove sorting` state that is not ⚠), dotted dates (`01.08.2026 - 31.08.2026`), a `19 : 49 : 05` countdown — and a held number stays on its own row when identical buttons retire.
- A number that could point at two elements is refused rather than guessed; a stale number says why it is stale (its text changed, or it left the page) and which number replaced it; a number from before a restart is refused until the agent reads again (the read says `numbers restored` and the restore header shows when they were saved), so a stale number can never land on a payment button; an act after a navigation needs no re-read when the target repeats.
- Consequential controls are marked ⚠ and a click on one is refused unless the agent passes `--confirm`: payments, deletions, sign-outs, alarm arming, buttons that publish as the operator (Post, Reply, Repost, Forward, Like — including like buttons whose only label is a count — Follow, Send via Direct Message), broker and wallet controls (trade, sell, close position, copy a trader, deposit, add funds, withdraw), reserve/book controls (`booking`), ads (`ad`), and a wrapper around a consequential button; `transfer`/`swap` are ⚠ only with a money or token word and `depune` only next to a money word; `inspect` names the ⚠ category and the matching term, and ⚠ badges are solid red.
- ⚠ marks only real controls — not a payment list link or an amount row, a `role=link` card for words deep in its text, Share, a bare `close`/`copy`, `Clear all filters` or `Sterge toate filtrele` (even with a `has-delete` class), a filter-chip Remove, "Order Status"/"Order history" links, "Sort order"/"Order by" buttons, "post edit history", "19 likes" or "3 reactions", a label-less × beside a text field, a button whose label runs over 100 characters (a badge tooltip), `self-transfer flights`, `Airport transfer` or `swap-stations`; a GET form is never ⚠ by its action, a form's action is matched by whole path word (Booking's Search is free), and a class like `information` no longer passes as a form.
- The same gate covers keys and downloads: `type --enter`, `key Enter` and `key Space`, and an arrow key that would choose a ⚠ radio or change a ⚠ select, are refused without `--confirm` when the key would press a ⚠ control or submit a payment, order or deletion form from any of its fields; `download <n>` on a ⚠ control (Pay, Delete, an ad link) is refused like a click and points at `click <n> --to=<dir> --confirm`; `key` and `inspect` report a field's live value, and a key, click or label click that checks a radio or box replies `checked now`.
- A click is refused when something else sits under its click point (the menu a page closes on scroll, an overlay) instead of landing on whatever is there — the ⚠ gate is checked against the live click point at click time, so a layout that shifts after the read cannot slip something else under the mouse; an element already in view is not scrolled before the click, a target our own scroll parked under a sticky header is scrolled clear instead of refused, and clicking a tall card lands on its header; the refusal names the cover's ⚠, a consent banner's buttons, or for a bare backdrop the dialog beside it and its buttons, listing accept/reject/close first (up to 8), and a cookie region or dialog that carries a number of its own lists its buttons too; a click that changed nothing names the element under its point.
- `--text=` targets: candidates are named with the numbers a read would give them, an exact label match is preferred, one clickable beats several plain-text nodes (`(clickable match)`), the value may be an unquoted remainder, a suggestion whose text is split by highlight spans is found, `click --text` and `inspect --text` work before a read and after a navigation without a re-read, and with no visible-text match they fall back to a control's `aria-label`/`title` (an icon button named "Close drawer" showing only `×`) and say `(matched by label)`; a visible-text match is never widened by names.
- Act replies report what really changed: in-page navigations (pushState, with the new page title) and late-landing effects (a device toggling a second after the click) instead of `same page`/`no visible change`; ticking clocks no longer pass for a change, a menu opening or closing on X no longer dumps the page as `changed:`, typing no longer pays the late-effect watch, and a reply that navigated shows the page title first and clips a long URL, so the title and idle time are never cut off; a click that removes elements names the outermost group once (`removed: drawer "Bump Go toolchain…" (77 elements)`, `1 element`), says `removed: page` rather than `dialog "<page heading>"` when `<body>` carries a class like `modal-open`, and clips the group's heading so the label never ends in a broken quote.
- Heavy single-page apps settle: the idle probe runs in the pane's isolated world with no silent main-world default (a page that replaces `Promise`, Angular/zone.js e.g. Ghostfolio, no longer pins it at `still busy after 15s` with a quiet network), and ignores blob: and long-running background requests, a repainting ticker of up to 8 nodes (idle after 2 s with `ticker ignored: …` instead of waiting 15 s), and polls of any method across up to three paths that never touch the DOM (`polls ignored: <path> every ~0.3 s`, sorted); a page-sized container whose class contains "loading" or a text-less, unanimated "loading" placeholder no longer counts as busy; a wait that still times out names its top churning nodes (`still busy after 15s (DOM churn: …)`) or the requests that held it (`network: 14 req in 2 s — POST /api/graphql ×8, …`, `64+ req` when the completion ring is full, three held paths sorted with `+N more`).
- Sign-in and captcha holds: Google sign-in is held for the operator like any sign-in (Gmail works in the window) and the agent is told to stop only when Google actually rejects the embedded browser; a captcha holds for the operator only when it gates the page — a Cloudflare "Just a moment" interstitial, a captcha beside a password field, one covering most of the viewport, or one on a sparse page with nothing else to fill (Google's "unusual traffic" page) — so invisible reCAPTCHA badges on contact forms no longer stop an agent; a password-change form on a signed-in page (e-bloc Setări) reads `signed in (password-change form)` without a hold, and typing into its password field is refused without holding the service or notifying the operator.
- `login:` detection: signed-in pages without a logout link read as logged in and a localized sign-out link (Ieşire, Abmelden, …) counts, while a hidden Sign out, profile link or composer, a product title containing `deconectare` or a product link whose URL contains a sign-out word does not, and a visible Sign in link always wins.
- A read whose article stops at a registration or pay wall says so (`wall: "Create an account to read the full story."`) instead of ending silently: the scan reads the whole visible page, open shadow roots and an article's own header included, prefers the gate nearest the article's end and the gate sentence over a "Member-only story" badge, finds a gate far below the article, mid-page under `<main>`, in a fixed sign-in bar anywhere, a metered wrapper, a 0×0 toast wrapper or a box that opens with hidden children, and matches the sentence across split or non-breaking-space text, including a "sign in / start a free trial" sentence whose links are its only matching words; the quote keeps the author's case and drops a `|` separator, scripts and hidden text are ignored, and a failed scan says `wall: scan failed — <reason>`.
- Not walls: a page whose body class merely contains `meter`/`gate`, a "Start a free trial" link in site chrome, an article body or a docs page, and WordPress "Continue reading" links (an icon span included) or docs CTAs — a gate link alone in a box after a teaser paragraph is a wall only with a subscribe/sign-in phrase and no article text after it.
- `read --compact` prints one line per feed post — number, handle, time, text clip, labelled counts, media, flags, quote — folding each post's action numbers (still valid for click/inspect), and a default read of five or more posts hints it; it remembers which posts it printed on a page, so after a scroll it prints only the new ones (`N new · M already seen · K gone since your last read`), `--all` replays the ones that scrolled away, only posts actually printed count as seen (a filtered or paged read leaves the rest new), the memory survives `back`/`forward`, and a read with nothing new is one line.
- Compact posts read correctly on X — ads, two-level headers, zoned times, real card domains and quote numbers: a quote's `[n]` is its card (not its photo), a post's own video stays off its quote line, a nested quote keeps its own path, a playing video keeps its duration and hour-long ones read h:mm:ss, an Article quote is detected from the card's label and shows its full title, a link card's host comes from its "From host" line or the card's label (never a t.co link), an inline link in the post text is never a card, quote clips and link labels join https:// splits, a post with no text or only punctuation shows no clip (action-bar counts and the Follow description are not text), an ad's `[n]` is its status link or absent (never its analytics link), and an `Ad` line inside a quoted post no longer marks the quoting post.
- `back` and `forward` walk the service's history and say where you landed and whether another step is possible, so an agent can open a post from a feed and return to the same place; the window's blank start page is never a destination, and a `back` that did not leave the page says so and names the way out; `wait --ms` without `--for` is a fixed pause.
- `[agent:browser scroll [service] [down|up|top|bottom] [--pages=N]]` scrolls by viewports and reports the position, how many feed items loaded or dropped, how much the page grew, and what changed, worded for scrolling (`bottom` on a growing feed: `reached bottom · feed loaded N px more`); it is open to subagents, and when the document itself cannot scroll it moves the page's main scroller (virtualised lists), skipping inner scrollers already at the requested end and never picking the page body, so lists inside a scrolled column move.
- `screenshot --numbers` draws each number on the image: badges avoid each other, logos, text, the glyphs below them (ad name rows included), neighbouring links and the line above, sit beside text links instead of covering their first letters, and an inline link with no free slot takes the badge under its line; a container taller than the viewport gets a dimmed badge that displaces nothing; badges never land on hidden controls, `aria-hidden` and disabled controls are listed in the `not drawn:` legend instead of badged, and the legend is never covered.
- Site notes: an agent leaves per-site hints with `[agent:browser note <service>] @<path|*> path|quirk|caution: <text>`; later visits by any seat see them once on open and on the first read of a page, labelled as unverified observations, notes for the current page before origin-wide ones and a site-wide caution kept to one line on a page with three notes of its own (no `notes: 0` line; a failed paged read does not mark them shown); anchors accept `@/path?key=value` (query-routed sites like e-bloc), re-anchoring a note to another path is not refused as a duplicate (`already noted` names the anchor), `note … [n]` resolves a nameless element, a note written by a subagent is stamped `<seat>/agent` and the `noted` reply says `as <seat>/agent`, `Continue`/`content` no longer trip the account-number filter, and loopback mocks keep separate notes.
- Secrets stay out of replies: denied and still-loading replies redact token-shaped URL parameters and a hash-route query (`#/reset?token=…`) like a real query, while a readable slug (`?id=coverpage-as-homepage`) is no longer redacted.
- `inspect`'s `in:` chain reaches a drawer at any depth and elides the middle (`div#app > div.gl-drawer > … > tr > td`), and `listeners: click on ancestor …` names the actual parent at that depth instead of the `…` elision mark.

### Clodex MCP server
- Subagents reach the browser pane as an MCP tool, without a shell: `cli/bin/clodex-mcp.js` is an MCP server (stdio, no SDK) and every Claude seat's CLI carries a per-seat MCP config for it, so a subagent gets the `browser` tool — the same verbs, replies and refusals as `clodex '[agent:browser …]'`, over the seat's own intent socket; a seat whose extra args bring their own `--mcp-config` (or `--mcp-config=<path>`) or `--strict-mcp-config` is left alone and a system row says the tool is unavailable, and when the claude_design strip falls back to `--strict-mcp-config`, the clodex server is the one server kept.
- The server is a proxy: every Claude seat gets `run/<seat>/mcp-tools.json`, its tool catalog built from the plugins and verbs enabled for it and rewritten when they change; `clodex-mcp` lists that catalog, forwards tool calls by name to the seat socket, negotiates the protocol version and announces `tools/list_changed` when the seat's grants change, and no browser knowledge remains in `cli/`; the socket maps a `{tool, args}` call through the owning plugin's mapper after the seat's grant check, so a tool is refused before its plugin code runs when the seat lacks it.
- A subagent's catalog is browser-only (no dm, exec, who, task list or memory); its SubagentStart brief is composed from the catalog and names the tool alone, so a seat with no tool-bearing plugin no longer tells its subagents about a `browser` tool it cannot use.
- The tool never answers with a tool error (Claude Code hides a prior failed call once another follows, and a subagent that cannot read a refusal retries it forever — apometre saw 1,170 retries in an hour): refusals, errors and `invalid:` argument rejections are plain text results (a subagent calling `release` or `close` sees "… is for the seat's main agent", refused by the same policy as the intent form), the tool's description says a refused call will not succeed on retry, the same call failing three times within a minute is answered `the same call failed 3 times — stop retrying` without reaching the seat, and a timed-out call answers "completion unknown — do not retry".
- `run/<seat>/mcp.log` is metadata-only: each line names what the call did beside the tool name — the browser tool logs its verb and service (`browser open x ok 9912ms`); a plugin declares which token-shaped arguments to log via `logKeys`, and anything else stays out of the log.
- For plugin authors: a plugin declares its own MCP tool and subagent policy (`tools` and `subagent` on `host.intents.register`), and the intent registry keeps only the generic rules — default-deny for subagents, tool-name uniqueness, a tool maps only to its own plugin's intent (no behaviour change for a granted seat); the plugin-tool contract is documented, core is pinned to carry no browser-plugin knowledge, and `clodex --help` lists the seat's MCP tools from its catalog (so a tool's verbs can no longer go stale in the help), bounding a tool's name like its description.

### Subagents
- Subagents drive the seat's browser pane through the `browser` MCP tool (see Clodex MCP server above): read, click, type, wait, download, screenshot, inspect, scroll… come back as the subagent's own tool result; underneath, every Claude and Codex seat exposes a per-seat socket and a `clodex` shell verb (`clodex '[agent:browser read wiki]'`) that the tool rides and that remains callable directly; long browser waits and downloads return inline, a plugin reply that takes longer than its deadline arrives in the seat's conversation instead, and refusals and errors exit non-zero so a script can branch on them.
- A subagent is refused everything else — dm, exec, who, the board, memory and every lead and operator verb — and told to return and let the seat's main agent do it; `release`, `close` and `--confirm` stay with the main agent (so a subagent cannot download a ⚠ control at all), and a refusal names the verb it may not use; a subagent may open its own tab (`open x:riot <url>`) on a profile the pane (any seat) already has open and close only that tab, so two subagents can read one signed-in site in parallel, and closing a tab that is not open says so.
- Both routes prove who is calling: a Claude Code hook stamps the subagent's identity into the call, so a subagent cannot release the seat's browser window or pass `--confirm`; the stamp is single-use, so a token copied from a transcript or a shell's `time` output cannot pass as the main agent; the hook runs a Node process only for commands that invoke `clodex`, stamps it behind `if`, `time`, `timeout`, `nohup` and `nice -n5` but not inside heredoc bodies, sweeps stamp files older than ten minutes and treats an empty one as missing; a looped `clodex` call is main only on its first run (documented).
- Subagent socket: on a Codex seat a `clodex` call carrying no `CODEX_THREAD_ID` is treated as a subagent (refused the main-only verbs) instead of as the main thread — the same fail-closed rule the Claude stamp applies — while a Codex clone's main thread is no longer refused its own privileged verbs.
- `[agent:sub <name|agent_id>] body` reaches one of the seat's own running subagents mid-run — it lands tagged `[parent …]` after the subagent's next tool call, and a subagent that finishes or is stopped first bounces the note back to the seat as undelivered; with it, the SendMessage tool can come off seats that only used it to redirect their own subagents; names resolve on current Claude Code builds (whose Agent tool result nests an `agent_id`), an empty body bounces `nothing queued: empty body` instead of queueing a blank line the subagent silently swallowed, and a long body spills to a file like a long `dm`.
- The SubagentStart brief carries a per-subagent trust nonce and a `subq.sh` hook drains the per-subagent queue that `[agent:sub]` writes; every clear — TUI `/clear`, `[agent:context clear]` with or without a prompt regeneration — wipes the seat's subagent queue dir, so a note can no longer be addressed to a subagent the clear killed.

### Messaging and conversation mode
- Conversation mode: an operator row shows only its origin glyph — ● typed in Clodex, ▯ sent from the phone app, ◎ sent through the remote API — with the words in the tooltip; the `you`/`phone`/`remote` labels are gone.
- Conversation mode: a phone message that carries an image is drawn as one operator row with the image inline; the raw `[agent:from user] (via ios)` prefix and the empty `Image:` tail no longer show.
- A dm to a seat that cannot park messages (Codex) while it is idle with a cold cache now bounces with the real reason and says plainly that nothing was kept, instead of `undefined` and a promise that it would be delivered after the peer's next turn.
- Operator inbox: each note has an × that deletes it (immediate, no undo); the row's mark-read click is not triggered by the delete.

### Intents and exec
- A seat granted a privileged verb (term, reboot, team create) or a plugin verb no longer freezes its ordinary intents — the allowlist carries a `*` for "every ordinary intent, including ones added later", and `*` never grants a privileged or plugin verb; stock hand and lead templates grant `sub`, seats saved before `sub` existed are rewritten once at launch so `sub` works there too, and a template (not a saved seat) that saved an explicit intents list before `sub` existed needs `sub` appended (`[agent:team template-save …]`) — the disabled bounce says so.
- Intent allowlist: the one-shot living-default migration is stamped on every first load, including a userData whose sessions.json is empty or malformed, so an operator's later explicit deny is never rewritten.
- Exec: an `[agent:exec]` reply now waits for the child's stdio to close, so a stderr line written just before exit is not lost from the reply, the ledger tail or the digest.

### Teams and ticket loop
- A seat in the team's root that holds no role (a Codex seat, an ad-hoc operator seat) no longer wakes the lead with a `spawned`/`retired` composition delta on every restart; the roster still lists it under `also live, no role`.

### Muse
- Seats on the PTY transport: `[agent:context compact]` and `[agent:context clear]` send the Muse TUI's `/compact` and `/clear` like Claude and Codex seats instead of bouncing as unsupported, so a compact briefing is delivered through the ordinary post-compact path instead of expiring unseen.

### Fixes and tooling
- Two tester fixtures (hidden-ai-reveal, hidden-ai-inspect) join the gate, and the subagent policy sheds a dead branch.

## 5.112.2 — 2026-10-04

- Browser pane: every act reply now says what it caused — the changed text for an in-place update (`changed: "…"`), `no visible change`, or the saved file's full path, size and type for a download, with repeat downloads reported as `same as <file>` instead of a numbered copy; `click` takes `--to=<dir in your cwd>`; new `inspect <n>` / `inspect --text=` shows an element's tag, attributes, listeners, cursor, position and HTML so an agent can see why something will not click; icon-only clickables take the image's alt as their label and image-only table cells keep their slot.
- Browser pane: a download saved under an explicit `--as` name is never folded into an identical sibling, a click download that outran its wait keeps the file at the path the reply named, `type` reports the field's value when the page text did not change, and a `--text` match reports when its number was assigned just now.

## 5.112.1 — 2026-10-04

- Browser pane: elements that only open through a script (rows with a click handler, links without an href, pointer-cursor cells) are now numbered as `clickable`, and `click --text=` targets visible text when nothing is numbered; `read` no longer floods its text head with a dropdown's options, and table rows keep their empty cells so a value can be attributed to its column.

## 5.112.0 — 2026-10-04

- Plugins: an engine half can now launch its own Electron child process through `host.runtime.electronChild` (desktop app only — a headless host refuses), the foundation for the browser pane.
- Browser pane (new plugin, off by default): agents granted the `[agent:browser]` verb can open a site in a persistent per-service browser window and read it as text plus a numbered list of links and controls, about 2,500 tokens per page.
- Browser pane: agents can click, type, press keys and pick options by number; while an agent drives, the window says who is driving and ignores your input, and a sign-in page hands the window to you with a notification — agents are refused password fields and told never to ask for credentials.
- Browser pane: agents can download by number or URL — attachments, inline PDFs and cookie-protected links — into the pane's downloads folder or a folder inside their own working directory, and take screenshots; the status bar shows what the browser is doing, and Manage Plugins lists each signed-in service with Forget login.
- Browser pane: an agent can now fetch a run of monthly statements on its own — you sign in once in the pane's window, hand it back, and the files land where the agent asked; see the plugin's README for granting the verb and the sign-in limits (Google sign-in is not supported).
- Voice: seats the ticket loop mints (hands, reviewers, research and design seats) now default to voice off, so a tap or space-to-record never lands on one; the per-seat voice toggle still turns a single seat on.

## 5.111.3 — 2026-10-04

- Settings: the single 'spill long intent bodies' switch is now three — ticket bodies, messages between seats and to the operator, and end-of-turn prose — so an operator can file long specs and dms while keeping the agent's closing prose in the transcript as written; an existing 'off' reads as all three off.

## 5.111.2 — 2026-10-04

- Spill: the model side-calls Claude Code makes on the agent's behalf (WebFetch's page summariser, and any other no-tools single-message helper call) are no longer treated as the agent's own turn, so their answers are never spilled to a file — WebFetch had been returning a 'filed at' pointer instead of the summary during injected turns.

## 5.111.1 — 2026-10-04

- Spill cut: the stand-in Clodex puts in a request where an empty turn must survive behind a system row is now a bracketed runtime note the model is told never to write; any stand-in the model echoes anyway is cut from the next request, counted, and the conversation view shows it as a dim 'echoed a runtime note' row instead of as the agent's prose.

## 5.111.0 — 2026-10-04

- Scratch clone rows: 'Cancel clone' acts only on the clone the menu was opened on (a clone that ended and was replaced is left alone), and the row no longer shows the archive × button.
- Conversation view renders assistant markdown — bold, italic, inline code, links by their label, headings, and pipe tables as real tables.
- Running from a clone is one command: `npm run setup` checks Xcode CLT, Node ≥ 22.12 and the CLIs, installs, and verifies node-pty can spawn a shell under Electron; `npm start` now fails with one sentence when that check fails instead of every session dying on open.
- Release preflight: after building the DMG, `scripts/release.sh` mounts it and proves the packaged app can spawn a shell through node-pty (the one failure the unit suite cannot see) before anything is tagged or pushed.

## 5.110.0 — 2026-10-03
- Scratch clone: a clone of a team lead or a ticket hand now starts on its parent's prompt cache — the clone's system prompt and spilled-intent expansion match the parent byte for byte, where before any role, lead or spill made the clone rewrite the whole context.
- Scratch clone: a clone no longer makes the wire proxy forget its parent's role on the clone's first request, and a fork that fails after the clone started retires the clone instead of leaving it running.
- Scratch clones now appear in the sidebar of the parent's window, badged `clone` with a 'clone of <parent>' hovercard note; a clone that exits on its own no longer leaves an 'exited' ghost row or an 'exited unexpectedly' toast.
- Scratch clone rows are read-only: no rename, move or delete; right-click offers only 'Cancel clone', which cancels it on behalf of the parent.

## 5.109.0 — 2026-10-02
- Memories: deleting a unit removes just that card and updates the agent's count, keeping your place in the list instead of reloading the overlay to the top.
- Terminal: `[agent:term exec]` no longer refuses when the seat's terminal tab is closed — the shell is opened on demand in the seat's cwd and the command runs there; open the tab to see it, with its output already in the scrollback.
- Teams: a team created on the default kit gets a lead with the stock lead's tool floor (35 planning/scheduling/web tools off, the claude-code-guide and statusline-setup agents denied) instead of every tool on; existing teams are unchanged.
- Scratch: `[agent:scratch begin] <what to research>` forks a clone of the seat on a warm copy of its context; the clone does the reading and sends the summary back as a message, so the seat's own transcript is never cut and nothing that arrives mid-episode is lost. A bare `begin` still takes the in-place path.

## 5.108.0 — 2026-10-02
- IPC Traffic: a message the seat's hooks pulled from its queue now shows as a `delivered` row the moment it reaches the CLI, and the pending badge drops with it, instead of the message vanishing after its `parked` row.
- Memory: `[agent:memory recall] <query>` returns the newest matching unit (it used to return the oldest) and lists the next two matches by id and age.
- Sessions: a Claude seat resumed from an "exited" row continues the turn the crash interrupted instead of waiting for input. A tool that was mid-run when the CLI died may run again on resume, since it left no result.

## 5.107.0 — 2026-10-01

- Peers: a seat moved to a peer keeps its stream mode and effort level on the far box instead of coming back as a terminal seat at default effort.
- Peers: a seat move that loses a same-name race on the far box no longer forgets the session that won it.
- clodexctl: a helm deploy records the chart's `web.port` (flag, read-back or carried value) as the context's web port instead of a fixed 8080, the dry-run preview shows it, and a `--json` docker failure carries docker's stderr instead of pointing at output it suppressed.
- clodexctl: a deploy whose ssh exits before the installer is delivered now reports ssh's exit and stderr instead of crashing on a broken pipe.

## 5.106.0 — 2026-10-01

- Seats: a multi-line delivery to a Claude terminal seat waits for the CLI's paste mode instead of being typed raw, so it can no longer end up stuck in the composer as an unsent draft.
- Messaging: the sender-line quoting now also covers a marker broken up by invisible or bidi characters and the hand/reviewer text the ticket loop embeds in its notices, so neither a peer nor a ticket report can pose as the operator or a system sender.
- Stream seats: a plugin dir the CLI fails to load (corrupt manifest, missing dir) is now logged and shown in the Activity drawer instead of failing silently.
- Peers: hiding a session row or creating a session on a peer no longer reverts visibility edits made from another window; every window follows the saved whitelist live.

## 5.105.0 — 2026-10-01

- Drawer tabs: the per-tab unread counts are gone; a tab that got something while hidden shows a dot (red when it was a failure), cleared when you open it.
- Seats: a delivery the CLI wraps as pasted text is no longer read as untrusted paste — the IPC prompt now says the wrap is an artefact of how Clodex types into the terminal and that the sender line sets the trust.
- Messaging: a line inside a peer's message that starts with `[agent:from …]` is quoted (`> `) at delivery, so a peer cannot pose as the operator or a system sender inside its own dm.
- Messaging: a delivery to a Claude terminal seat that would be 4 or more lines is handed over as an attached file instead of pasted text, so the CLI no longer wraps it as untrusted paste (short deliveries stay inline).

## 5.104.0 — 2026-10-01

- PTY composer: a pasted image's path is sent as `Image: <path>` instead of `Image #n: <path>`, since the CLI numbers image marks per session and the draft's number never matched.
- Context bar: Bedrock model ids (`us.anthropic.claude-…`) now get the same 1M window as the plain id, instead of a 200k bar.
- Stream seats: changing only the Model in a seat's Edit Settings now switches the running CLI in place (`set_model`) instead of restarting it, so the seat keeps its context; a model the API rejects leaves the seat on its old model and shows the CLI's error.
- Env scopes: `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_ENVIRONMENT_KIND` and `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` can no longer be set through a global/workspace/session env scope or the override file — on CLI 2.1.286 any of them makes an exported `ANTHROPIC_BASE_URL` beat the seat's settings, bypassing the wire tee.

## 5.103.0 — 2026-10-01

- Subagents: an agent file's `omitClaudeMd: true` now reaches the CLI, and the built-in clodex-locate and clodex-redproof agents set it, so a lookup or red-proof no longer bills the project's CLAUDE.md on every request.
- Stall alarm: a seat resumed after it died mid-tool-call now reports that call as interrupted with an unknown outcome, instead of as a plain failed call.
- Stall alarm: a seat whose recent transcript is dominated by the CLI's 70KB prompt-snapshot records no longer loses its last-tool field; the reader re-reads a wider window when the usual tail names no tool.
- Exec results: a long last stderr line (a test digest with many slow-test advisories) now reaches the seat head-first instead of as a tail of advisory fragments; the run-tests digest itself caps its advisories at three plus a count.

## 5.102.0 — 2026-10-01

- An image sent to a terminal seat is announced as "Image: <path>" without a per-message number that never matched the CLI's own [Image #n] mark.
- Stock templates no longer deny the TaskOutput tool the CLI removed in 2.1.277, the sonnet alias resolves to Sonnet 5.5, and the context bar reads the 1M window for bare Opus 5.5 and Sonnet 5.5 ids.
- A message injected into a terminal seat no longer stalls at the CLI's "Removed N invisible characters — review" prompt: the characters that trip it are stripped before the write.
- Wire: Claude seats opt in to the CLI's gateway hint headers; a subagent or compaction request is recognised by `x-claude-code-request-class` as well as by prompt text, so a reworded CLI prompt no longer blinds the classifier.
- Wire: a seat whose system prompt merely mentions the CLI's subagent billing flag is no longer classified as a subagent for its whole life, which silently dropped its intents (two review verdicts were lost this way).

## 5.101.0 — 2026-09-30

- Docs: eleven stale sentences corrected across messaging, how-to, peering, file-view, telemetry, teams, renderer-events, the spill notes and the default kit's description.
- A task verb's outcome still diverts around an open draft when the seat's acks file cannot be written.

## 5.100.0 — 2026-09-30

- A large message's row in the phone's Files list matches the path the transcript shows again, stays listed after the 30-minute sweep and opens from its durable copy; the Intel build recipe in release notes and the `clodexctl get … | xargs logs` example in `clodexctl help` are corrected.
- Web composer: a failed image upload removes only its own chip (no longer the chip of a later draft with the same number), and a pending image whose chip was typed over still sends once the upload lands and the chip is restored.

## 5.99.0 — 2026-09-30

- A pasted image shows as a thumbnail above the seat's composer, with a × to drop it, so it is clear one is already attached before you send.
- In the browser a pasted image shows its thumbnail immediately, dimmed until the upload lands; the desktop Transcript pane draws images that arrived without an [Image #n] mark.
- Docs: 64 contradictions with the code fixed across docs/how-to.md, exec-tools.md, file-view-api-contract.md, comment-paydown.md, peering.md, architecture.md, renderer-events.md, messaging.md, sessions.md, teams.md and telemetry.md.

## 5.98.0 — 2026-09-30

- Conversation mode tells a message typed in Clodex (`you`), one sent from the phone app (`phone`, with its own glyph) and one sent through `clodexctl dm` (`remote`) apart; the phone transcript carries the same `client` field.
- The deploy-fix briefing Clodex injects into a session is no longer styled as a human message.
- A ticket verb's success confirmation (`created`, `→ spawning …`, `respec'd`, `cancelled`, …) now rides the lead's next turn instead of waking it for an "aha"; errors and refusals still arrive at once.
- An intent body left unclosed no longer swallows the rest of the reply: only its first line is applied, the rest renders and delivers as prose, and the seat is told to close its bodies; a review verdict, scratch summary or context briefing left open is refused instead, so it can be sent again whole.

## 5.97.0 — 2026-09-30

- Deleting a team whose manifest no longer loads now also drops its ticket watches, so a team later created on the same root does not inherit them.
- A preserved suite-failure file is numbered by the same review round as the diff and verdict beside it.
- Phone: user messages in the transcript now carry thumbnails of attached images (`transcript-images` cap), downscaled to 256px on the host.
- Conversation mode: every human message carries the operator circle badge — `you` for a prompt typed in Clodex, `remote` for one sent through the phone app or `clodexctl dm`.
- Phone: every image attached to a message reaches the transcript, even when the CLI wrote fewer `[Image #n]` marks than images.

## 5.96.0 — 2026-09-30

- Sandbox launch can no longer hang on a git fetch waiting for credentials or a dead remote; the fetch times out after a minute and the launch reports the unresolved ref.
- A sandbox whose wire peer could not be registered now comes up and says so, instead of failing after its containers started.
- Sandbox status distinguishes a Docker daemon that did not answer from one that is not running.
- Web UI: a viewer joining a running seat no longer sees a garbled first line when the scrollback was trimmed mid-escape.
- Clodex now reads `CLAUDE_CODE_USE_BEDROCK`/`VERTEX` the way the CLI does (on only for 1/true/yes/on); `=off` no longer switches a seat to the jsonl-only path.
- `CLAUDE_CODE_USE_FOUNDRY` and `CLAUDE_CODE_USE_ANTHROPIC_AWS` are recognised as tee-blind backends and survive the inherited-env scrub.
- A wire-routed seat no longer prints a second status line under the wirescope bar.
- Web viewer: a dropped socket now fails the popovers that were waiting on it instead of leaving them on "Loading…" until reopened.
- Composer: Escape while a `/command` draft is mirrored into the pty now clears the draft on both sides, so a later Enter can no longer submit a stale fragment.
- Help panel: opening a search hit keeps the hit list while the query is in the box, so Enter keeps working.

## 5.95.0 — 2026-09-30

- Transcript pane, Conversation mode: unfolding a turn driven by a reminder, ticket notice or report now shows that message open; it no longer sits behind a second identical fold.
- Long DMs and ticket reports spilled to a file now keep a durable copy under the seat's spill dir: clicking the attached path in the transcript or the Files pane still opens it after the 30-minute messages sweep.
- Phone API: session rows carry `activityTs` (epoch ms of the seat's last wire event, null if never stamped) and the `activity` SSE event carries `ts`, so a client can show a true idle age after a reconnect.
- Moving a seat to a peer now carries its timed keep-warm hold; before, only the perpetual one survived the move.
- Peer import no longer commits a file that shrank while it was being read; the import fails with the byte counts instead.
- Retrying a failed seat from another workspace's window no longer moves it into that workspace.
- Forgetting a seat from another workspace's window now also removes its drawer terminal.
- Web UI: "Open in Terminal" no longer opens a terminal on the machine serving the page; the browser shows what it cannot do instead.

## 5.94.0 — 2026-09-29

- Transcript pane, Conversation mode: when a turn driven by a ticket notice, report or reminder folds to one line, the agent's closing words (or their filed-prose link) now show below the fold at turn level instead of hidden inside it under the ticket.
- Wire billing now prices claude-mythos-5 and claude-mythos-5-1 traffic, and a test fails when a vendored wirescope price row has no matching row in Clodex.
- Proxy status in a peer window or the web UI no longer reads a live session as dead (or a dead one as fresh) when the two machines' clocks disagree.
- The repeated-command guard now runs on every Claude seat, not only ticket hands: a third identical Bash call in a row is denied with the seat's name, so a lead waiting on a merge cannot burn its context polling.
- `[agent:remind list]` and `[agent:remind cancel <id>]` no longer show a false "unclosed" chip in the transcript; the list card reads "list reminders".
- Wirescope v0.6.77 vendored: the proxy now answers Claude Code's "no visible output" retry itself with an empty turn instead of forwarding it (`SWALLOW_EMPTY_NUDGE`, default `routed` = routed seats only), so a seat that ends a turn silently no longer pays a second request; swallowed retries are counted per agent on `/_status`.

## 5.93.1 — 2026-09-29

- Wirescope v0.6.76 vendored: side-calls downshift to claude-sonnet-5-5, which is billed at its own sonnet-5.5 price row, and the /_admin page lists at most five subagents seen in the last 24 hours, folding the rest into one count-and-cost line.

## 5.93.0 — 2026-09-29

- Team prompts: the hand prompt is one file again (`clodex-team-hand.md`, ~10 KB, down from two files totalling ~25 KB) — duplicates, anecdotes and five contradictory instructions (red-proof route, comment check, who merges, working directory, which suite counts) are resolved; the `clodex-commit` paragraph that named an ungranted command is gone.
- Seat prompts: the generated `[agent:…]` intents block every Claude seat carries is 16.5 KB, down from 22.1 KB — one greedy-body rule instead of seven, a shorter exec section, and no sentences about the prompt itself; the grammar and every rule a seat must follow are unchanged.
- Docs: the session-lifecycle table, the full record-droppers list and the workspace rules are merged into `docs/sessions.md`; the test doctrine's case studies are in the new `docs/tests.md`.
- Team lead prompt: 14 KB, down from 35 KB — the `task accept` teardown tables and the reject/respec essays are one paragraph each (the teardown matrix now lives in `docs/teams.md`); every verb, ruling and carve-out a lead must follow is unchanged.
- Prompts: a byte ratchet (`test/prompt-ratchet.test.js`) fails the suite when a shipped role prompt or the generated intents block grows against master without a `Prompt-bytes:` trailer in the commit message; the default kit's lead prompt is synced to the trimmed library one (14.3 KB, from 32.5 KB).
- Lead prompt: `[agent:task …]` is named as a team intent again, the MERGE FAILED / no-commits exception and the docs/teams.md pointer are stated precisely, and the default kit's lead prompt is byte-pinned to the library one.
- Seat prompts: the `[agent:team …]` grammar rows (~3 KB) now render only for the team lead — the only seat whose team verbs are accepted; every other seat's intents block is that much shorter.
- Peering: the remote server can no longer double-bind or survive a stop issued mid-start (including an engine shutdown during a queued resync), a peer stream that never gets a response is closed after the staleness bound instead of hanging, a dialect probe that outlives an identity change is discarded, and a control token acquired for an attachment detached mid-request is released instead of leaked.
- clodexctl: the contexts file is written atomically (temp + rename), undeploy refuses a contexts file that fails to parse instead of treating it as empty, node lookups no longer match Object.prototype keys, and the deploy token-delivery session cleanup retries once on a 404 that raced the engine's restore.
- Renderer: bracketed-paste scrubbing, file-path scanning and markdown heading trimming are linear on crafted input (a 20,000-char run no longer stalls the composer), and bust/transcript token counts gain the M tier instead of printing "1000k".
- Renderer: restarting a seat from any checklist popover keeps its label, backend, team, effort, posture and account on the rebuilt row; a respawn focus hint expires after 10 s so a later reattach of the same name cannot steal focus; Escape and the close chord still close a dialog stacked over the narrow-screen dock sheet; a dangling `--model` with no value is dropped from a seat's args.
- Hooks and engine: a Codex seat still receives its identity when the transcript relink fails; a parked-mail drain interrupted mid-claim is re-homed by the next drain instead of lost; a second Clodex instance sharing a cwd no longer discards the user's Codex hooks backup on cleanup; `-m=NAME` is read as a model like the other spellings; a session moved between workspaces keeps its web scrollback ring.
- Seat prompts: the generated intents block every Claude seat carries drops the duplicated peer-message and example paragraphs (~12.8 KB, down from 13.6 KB); every rule a seat must follow is unchanged.
- Engine: a parked-mail claim orphaned by a dead drainer is re-homed the moment any pending check runs, not only when new mail arrives; the "serving on host:port" log no longer fires for a remote server stopped before its start finished.
- Tests: the peer-shell reload case no longer races the first replay frame under a loaded suite (5 false failures at the merge gate).
- Renderer: URL detection in file-path scanning and the heading/bullet/ordered-list line matchers are linear on crafted input (a 20,000-char run of `a.` or of blanks before a Unicode line separator no longer stalls the pane).
- Peering: releasing control while the acquire is still in flight now releases the token the box mints instead of leaving the peer in control of a session the user let go.
- clodexctl: the contexts file is saved through a symlink instead of replacing it with a regular file, and undeploy's region lookup no longer matches Object.prototype keys.
- Peering: releasing control while the acquire is in flight no longer shows a "released" error chip; the park-cap timer sees mail orphaned by a dead drainer; the own-scope test selector now picks up tests that pin a changed non-JS resource by file name.
- Deploy: `/api/peer/hello` advertises a process-level `bootId`; `clodexctl deploy ssm` token delivery now waits for the engine's `bootId` to change before deleting its throwaway session, so a poll that lands before the restart or after it both end with the session gone — the OAuth token no longer lingers in a leaked session's scrollback. Old engines without the field keep the previous behaviour.
- Library: a file you wrote into ~/.clodex before Clodex started shipping one of the same name is no longer replaced by the shipped copy on the second launch; it is kept and reported in the seed report instead.
- Accounts: launching Clodex from inside a seat that runs on another account no longer moves every default seat onto that account — the desktop app drops an inherited `CLAUDE_CONFIG_DIR` at startup.
- Teams: a ticket hand now uses the team's own copy of its role prompt, as reviewers already did, instead of the prompt named by the template the team was created with.
- Wire stripping: new sessions default to level 2, ticket hands start with stripping off (they are short-lived, so the one-time re-cache never pays back), and choosing Off in New Session now sticks instead of reverting to the level the name last ran at.
- Stock hand prompts now tell a ticket hand to append its CHANGELOG bullet as the last line of `## Unreleased` instead of directly under the heading, the placement that made parallel tickets' merges escalate on a CHANGELOG conflict.
- New Session and Settings label Standard mode "Standard (all tools)" instead of "CLI as-is", since Standard sessions now start with wire stripping on too.

## 5.92.0 — 2026-09-29

- Renderer: the 💥 chip and its panel count "genuine" busts by one rule; bust/help/selection popovers recover from a failed fetch instead of sticking on Loading or clearing a badge they could not read; strip, history and hold menus act on the session they were opened for even if the active session changed; the session-info popover closes when its session's row goes; the selection badge follows a session switch; files rows keep their working directory across a failed open; the voice picker shows a stored voice the system no longer lists.
- Renderer: an account labelled `custom` can no longer be registered and an existing one is no longer listed — re-add its folder under another label (it collided with the picker's custom sentinel); `--model` stripping handles an empty-valued or doubled flag; plugin ticks no longer erase the team header or unsaved append-prompt ticks in the checklists; Alt+W on the web frontend respects the dock sheet; a disposed voice composer cannot send; env rows tolerate a missing value; cross-OS cwd warnings fire from a box with a non-standard home; an in-place restart keeps focus on the restarted seat; a bare `[agent:end]` is no longer highlighted as a firing intent; team-name suggestions never return the taken name; a pending-mail outbox row is labelled.
- Renderer: Edit-tab saves are no longer refused as "changed on disk" on every save, and "Keep editing" stops the conflict banner re-raising on each focus; a failed Docker check says so instead of claiming Docker isn't installed; the hovercard and statusbar agree on request and cost scope; the selection popover keeps its proxy-error note beside the count and reports an unreadable queue file; a done subagent no longer shows active after a seat switch; a machine-driven turn that only files a ticket, or that hit an API error, stays visible in Conversation mode; the Codex warnings chip survives a multi-line draft; a case-variant library plugin spec is recognised as the library; the startup banner counts `muse` as an agent CLI.
- Renderer: ANSI colon-form SGRs (truecolor with colorspace, curly underline, truncated 38/48) render correctly; markdown fences with multi-word info strings, intraword underscores, nested fences, tables under list items and links with `)` in the URL parse correctly; time/size counters and the main token counter no longer show unit-boundary values like "1000k" or "60m ago"; session-info never prints "null ago"; URL detection drops trailing punctuation and `app.js.map` no longer opens `app.js`.
- Renderer: a peer's or proxy's report can no longer inject markup into the wirescope panel, and a stale cached report is labelled as such; a pasted draft containing a bracketed-paste end marker no longer breaks out of the paste; text you typed as `[Image #N]` is no longer deleted on submit; a dropped filename with control characters is quoted safely before it reaches the shell; diff line numbers no longer shift after an in-hunk `---`/`+++` line and a very large diff no longer throws; renaming a library agent, skill or exec command by letter case only no longer deletes it, a refused delete now says so, and the prompt editor clears its invalid-name border; reserved env names are reported as skipped instead of silently dropped, and a CR-only line break now separates variables; collapsing or switching a role row with unsaved edits asks first, and a failed team re-open no longer leaves an unbound popover.

- CLI: an SSM re-deploy no longer leaves the saved node on a dead token; a corrupt contexts file is refused instead of silently replaced; deploy deletes its `clodex-token-*` shell once it sees the engine restart; helm deploys save the ports and web state actually installed (`--set wirePort`, `--values` with web disabled); the Fargate secret hint carries `--profile`; a `--docker --host` destination is validated before it reaches ssh; `import` skips labels that are not valid node names, duplicate names, unnamed peers and malformed box ids instead of storing or misreporting them, and `__proto__` can no longer be created as a node; `agent exec` no longer exits 0 before its message was sent, `logs -f` no longer crashes on a failed refetch, bash `exec --timeout` is honoured before the stream opens; an SSE overflow reports one error, and a connection dropped mid-body exits 3 like any other connection error.

## 5.91.0 — 2026-09-29

- Teams: a role brief can no longer forge an intent line in the roster digest; a team whose seed fails validation no longer leaves an unloadable team.json that blocks its name forever; renaming a role carries its team-owned template and prompt along instead of stranding them; a worktree seat stays on a team whose root is reached through a symlink; a failed kit exec copy no longer leaks the template and prompt copies; a watchdog of 0 or less is refused instead of stored as "nullms"; Delete Session… on a seat whose worktree was removed by hand now drops its record; a branch name starting with `-` is refused before it reaches git; a tray or Window-menu action on a closed workspace now reaches the window it opens.
- Sandbox & import: deleting a box while its Start is in flight no longer leaves an orphan container and peer row; a stopped box no longer hides a real port squatter from Start; deleting a box now removes its auth.env and compose.yaml so a re-created id starts clean; a mount target spelled with `.`/`..`/a trailing slash is canonicalised before the reserved-path check; a checkout path with ` #` or `: ` no longer breaks the generated compose file; a seat import that fails mid-commit is rolled back instead of blocking the name on the far box, and a stale staging no longer blocks a retry until restart; a symlinked cwd is judged by its real path; deleting a sandboxed team whose manifest no longer loads still removes its box.
- Tickets viewer: a write from the viewer no longer erases malformed records it cannot parse; closed-ticket cost and round counts are computed from the board's own task dir (so a board without a team manifest and legacy tickets show real values); a search hit is no longer dropped when case-folding changes the text's length; an undispatched open ticket no longer shows another session's live cost.
- Plugins: a plugin whose renderer half keeps failing is now quarantined like an engine failure; an update whose upstream changed its plugin id is refused instead of replacing a working plugin; a same-version update or an update to a never-registered plugin now flags the restart it needs; a restart-required rescan reports the plugin as changed, not added; a plugin whose entry path escapes its directory is refused at registration as it is at discovery; a symlinked plugin lists as a directory; a disabled plugin can no longer register session or IPC subscriptions; an async host method that rejects answers a proper error instead of escaping; the notification cap counts the title; `notify.user(null)` and a refused settings patch answer errors instead of throwing or lying.
- Remote / web host: a JSON `null` body or a malformed percent-escape in a route or `/exports/` path now answers 400 instead of 500 or crashing the app or headless host, and an export whose filename has non-Latin-1 characters now downloads instead of crashing the headless host; multi-byte characters split across request chunks are no longer corrupted; releasing peer control on stop clears the owner's mark; a viewer that reconnects mid-close no longer loses its attach; a resize after the last viewer leaves is honoured; a negative transcript `limit` is clamped; a session name reused after a stop no longer replays the old scrollback.
- Wire: an upstream URL with an unsupported scheme answers 502 instead of crashing the host; a bad upstream URL or a failed decompressor now ends the turn with an error instead of leaving the seat "thinking" for 15 minutes; the chatgpt-backend SSE detection now fires; re-opening a peer after its box turned token-gated no longer leaves the old ungated forward running, and a failed tunnel open lowers the forward it raised.
- Accounts: moving a seat back to the default account no longer pins it to a second copy of the Keychain credentials; a dangling `~/.claude/settings.json` symlink no longer orphans a half-created account dir and blocks the label; a seat whose config dir differs only by a trailing slash is no longer restarted onto a different store; a dangling shared-dir target is no longer linked into a new account; an account seat's inherited `CLAUDE_CONFIG_DIR` survives the marker scrub and its settings are read from that dir; muse's bypass posture is detected however its two options are ordered or `=`-joined; a codex `-mNAME` model flag is stripped when a model template is derived.
- Peers: a peer seat's context menu now offers Edit Skills and hides Reload (fresh) on bash seats, matching a local seat; taking control of a peer seat that was detached mid-request no longer saves a stale claim; the peer New Session dialog no longer acts on a different dialog opened while the create was in flight.
- Peers: a peer that answers an attach or event stream with an error is retried instead of stranded (a refused terminal seat could never be re-opened); detaching during a reconnect no longer leaves a ghost stream doubling output on re-attach; a hub no longer opens two event streams to one spoke; non-ASCII split across a response chunk is no longer mangled; a peer whose version probe failed once is now re-probed instead of never marked for upgrade; changing remote settings while the server is still starting no longer leaves an orphan listener.
- Seats: a Codex seat's exit no longer restores a stale hooks.json backup over a file you edited since; a hook batch parked by a drain that died mid-claim is recovered instead of lost; a hook payload larger than the argv limit no longer fails open; the SessionStart hook keeps its identity context when the transcript relink fails; large transcript records no longer delay intent delivery by seconds; a multibyte character split across a read chunk no longer arrives as U+FFFD; a slash command that dies after the Ctrl-U is no longer re-parked as mail; a respawned or moved seat is no longer left unreachable by its predecessor's socket teardown.
- Sessions: a failed move-to-peer of a seat that was not running here no longer starts it; moving a stopped seat to another workspace now removes its row from the source window; renaming a seat carries its memory load log along instead of leaving it for the next seat of that name, and is refused while the new name already has a load log; an exec whose process fails to start is reported as failed, not "started (pid undefined)"; the exec status reply stays under its 400-character cap without splitting an emoji.
- Tickets: the slow-test gate now counts a branch's `cli/test/` changes as owned, so a slow test a branch adds there is sent back to it instead of passing review and landing on master; a spec-confirm probe survives a transcript repoint (a hand that /clear'd right after dispatch is no longer read as never having confirmed); a tracked `.codex/.gitignore` in a ticket tree is left alone instead of overwritten (Codex ticket trees no longer start dirty); a briefed `team create` keeps every kit role, not just lead/hand/reviewer.
- Sessions: a Codex stream seat whose read-only cap was written `-s read-only -a never` or `--sandbox=read-only` now gets the read-only codec it asked for (it ran workspace-write); a dm relayed through a hub whose peer label is a URL or hostname now reaches its destination; a scratch `mark` re-issued while its end is still pending is refused instead of silently dropping the close; a stream seat no longer sends new text ahead of what its outbox already holds; a scratch end in the same reply as a `team create` or `spawn` now sees that dispatch; a detached seat's replay no longer paints half an escape sequence as text; terminal auto-replies no longer count as operator input for the idle-restart timer.
- Tickets: Delete Team and role removal now refuse while a done ticket is still in the verify loop or awaiting merge, and role removal also refuses while a started ticket is pinned to a seat that has gone; a `task cancel` with no reason still tells the working seat to stop; a ticket the lead closed out is no longer stamped MERGE FAILED by a merge that resolved late; an accept whose board save fails after the teardown reports what was removed instead of "nothing"; a held verify shows as held, not "in review"; a branch that moves CHANGELOG.md is no longer told "no entry is owed"; a child directory named `..something` is no longer treated as escaping the tree.
- Team popover ▸ Roles: the reviewer role's template is now a picker over the installed reviewer templates (the team's own first, then the library), so a box whose library is read-only can point its reviewer at another template instead of editing the stock one; agents still cannot repoint a reviewer through [agent:team role-set].
- Stores: a note or reminder whose save fails is now refused instead of acknowledged (a shout acked as delivered but lost; `[agent:remind]` reporting "scheduled" for a reminder that never fired); a workspace rename containing quotes or newlines is refused rather than corrupting agent and skill frontmatter; a stale skills-seen file no longer denies skills you had enabled at an upgrade; seat.json is not rewritten after a failed sessions.json write.
- Codex stream seats: a refused sandbox/approval flag written as --flag=value is now stripped whatever its arity (only the arity-1 form was), so it can no longer reach the app-server argv.
- Templates: "Export as Template…" reports a failed save instead of closing silently (the library is read-only inside a sandbox box); a failed template removal now says why, and a box pinned to a commit says so once in its rebuild toast.
- Sandbox web UI: saving or removing a library template inside a box no longer fails silently — the library is a read-only mount there, so the editor now opens library templates with Save disabled and says to edit them on the host or save a team copy, and a write that does fail reports its error instead of leaving the dialog open.
- Sandbox: a box whose seats sign with the seeded CLAUDE_CODE_OAUTH_TOKEN no longer raises "Claude login expired" for a stale claude login left in the box's own credential file (its seats never use it); when the notice does fire inside a box it names the box and says to log in there.
- clodexctl: a node that points at the local engine (loopback host, the engine's port) no longer needs its token spelled out — a tokenless entry inherits the engine's own wire token, and `create node --import` run inside a sandbox box now seeds `local` with the box's token (it read only the GUI's remote.env, so the imported node was tokenless and every call after it answered unauthorized).
- Tests: direct pins for stores' quarantine-rename failure path, the uiSettings sanitizers, and the codex stream seat's read-only/strip argv rules (previously reached only through their callers).
- Sandbox: the Rebuild toast names what it built — the tracked ref and sha, the dev checkout, or the pinned image — and flags a box pinned to a fixed sha, instead of always saying "on the current code".
- Sandbox image: about 800 MB smaller unpacked (roughly 450 MB less to pull) — two layers that duplicated /opt/muse and /app are gone, and the npm/node-gyp build caches no longer ship.
- Ticket loop: advancing a seat to its next ticket now reports a held or parked spec instead of "delivered"; a re-verified close DMs the lead as re-verifying, not done; a solo-board reject names the lead instead of "no live seat"; a post-merge run that executed zero tests keeps its output file.
- Sidebar: an Active status chosen in a workspace that had no saved view survives the next open; a peer row that fails validation is expanded so its error is visible; Settings lists a context-threshold override for a model family Clodex ships no row for.
- Session manager: a seat whose spawn fails at the skills gate or the muse settings write no longer leaves a stale proxy route row; Delete Session… keeps the worktree (and says so) when the old process has not exited within 8s instead of removing a checkout something still runs in; cancelling a scratch mark whose begin is still pending is acknowledged rather than refused; a reboot-notice flush on a recycling seat disarms its timer.
- Docs: an ssh-installed node's clodexctl context needs --url with its --token (a token alone names no transport); cli/README corrected.
- Sandbox on Linux: a work volume whose root was already re-owned by 5.90.0 but whose files were not is fixed on the next start; a peer note claimed into an unreadable inbox is logged and skipped instead of crashing the claim.
- Sandbox: a work volume first populated by the image user is fully re-owned on a Linux host, a desktop uid with no passwd entry no longer breaks box start, and Stop no longer overwrites port numbers you were still typing.
- A seat's [agent:shout] or [agent:remind] now bounces with the reason when the inbox or reminders file is unreadable, instead of dropping the note into the log; the skill catalog still opens when skills-seen.json cannot be read.
- Tickets board and team popover now show what the loop is doing with a done ticket — "suite running (since 14:02)", "re-measuring", "spawning reviewer" — instead of "in review" from the moment of task done, so a reviewer that has not appeared yet is not mistaken for a stall.
- Scratch: a bare [agent:scratch cancel] while an unlabelled begin is still pending now acknowledges cancelling it instead of saying no episode is open.
- Seat import: a reminder row the store refuses no longer fails the whole import — it is counted as dropped; sandbox entrypoint: a partial work-volume re-own warns instead of aborting the boot.
- Ticket loop: a host restart no longer leaves a ticket showing "spawning reviewer" when no reviewer seat survived it; the verdict summary for a lead-held ticket no longer suggests a reject that would bounce.

## 5.90.0 — 2026-09-28

- Test suite: the standing set of slow subjects that tripped every post-merge run is fixed at the mechanism (the shipped library is seeded and the fixture git repo built once per file, then copied per case) or allowlisted with its measured reason (real git and bin subprocess chains), so a ticket is no longer rejected for slowness in files it did not change.
- Reminders, notifications, per-agent defaults and the skills-seen record are now loaded the way sessions/workspaces/settings are: a corrupt file is moved aside instead of being overwritten on the next save, and an unreadable one refuses saves until it is readable again; the env-defaults seeding guard under tests now checks the directory the env store actually lives in.
- Docs: docs/map/stores.md — a symbol-level map of stores.js (16 regions, 117 rows), gated by test/module-map-fresh.test.js.
- Docs: docs/map/engine.md — a symbol-level map of engine.js (15 regions, 101 rows), gated by test/module-map-fresh.test.js.
- Docs: docs/map/ipc-handlers.md — a symbol-level map of ipc-handlers.js (20 regions, 270 rows), gated by test/module-map-fresh.test.js.
- Web GUI: opening a sandbox console (or any of the engine's own loopback links) from a browser on the SAME machine now works whatever the address bar says — 0.0.0.0, the Mac's .local name, a hosts alias — because the engine reports whether the browser's connection arrived over loopback; a tab the engine tunnelled in is still treated as remote.
- Sandbox preflight now detects a Docker daemon whose Compose plugin is missing (Ubuntu's docker.io package) and says how to install it, instead of failing Start with docker's raw "unknown shorthand flag: 'p'" usage text; the ssh installer warns about it at deploy time.
- Sandbox dialog: the web, wirescope and wire ports of each box are now editable (validated, applied on the next Start); the ports line shows when a port was bumped from the one asked for.
- Sandboxes on a Linux host no longer crash-loop with EACCES on /data: the box starts as root, remaps its `clodex` user to the host uid/gid, and drops to it, so bind-mounted state dirs and work dirs are writable on both sides; and a second box no longer reuses a sibling box's published ports while that sibling is down. An `image` override keeps running as the image's own user. A box whose state was hand-chowned to 1001 needs a one-time `chown -R $(id -u):$(id -g) ~/.clodex/boxes` on the host.
- Docs: docs/map/renderer.md — a symbol-level map of renderer/renderer.js (19 regions, 134 rows), gated by test/module-map-fresh.test.js.
- Docs: docs/map/session-manager.md — a symbol-level map of session-manager.js (20 regions, 197 rows), gated by test/module-map-fresh.test.js.
- Docs: docs/map/team-tickets.md — a symbol-level map of team-tickets.js (20 regions, 133 rows), gated by test/module-map-fresh.test.js.
- clodexctl inside a box: the sandbox image and the ssh installer put `clodexctl` on PATH, and with no node configured it talks to the box's own engine (the wire token from CLODEX_REMOTE_TOKEN or the engine's remote.env, on the engine's remote port) — `clodexctl get sessions` works on a fresh sandbox with zero setup. On an ssh-installed node the wire token sits in the service's systemd drop-in, so pass `--token`/CLODEX_TOKEN or create a node once. An explicit node, CLODEX_URL/CLODEX_TOKEN, or --url/--token still win.
- Docs: a symbol-level module map format (docs/map/, README there) with a suite gate — a mapped symbol that is renamed, a function of 40+ lines nobody mapped, a pin that names a test which does not mention the symbol, or regions listed out of file order all fail test/module-map-fresh.test.js. scripts/symbol-index.js (acorn) is the shared extractor and the map author's tool. No maps ship yet; the six giants follow one ticket each.
- Injection: a message delivered into a seat that is still loading its transcript (a big --resume) is now submitted once the CLI has actually read it, instead of sitting in the composer until someone presses Enter — the boot Enter nudge waits for the seat's echo and gives up after 2 minutes, not 20 seconds.
- Team popover: a role row's Save button now lights up only when a field on that row has changed and goes quiet again once saved (it used to look inactive at all times, so an account change seemed not to register); closing the popover with unsaved role edits asks first.

## 5.89.0 — 2026-09-28 — Research-burst fixes: stores that never save over an unreadable file, a ticket loop that stamps and kills what it abandons, seats that reap and restore

- Team verbs: `[agent:team sandbox down]` on a team whose box is already gone now removes the stale sandbox.json the app menu was still offering; a seat-cost stamp that cannot read or write its cursor file is logged instead of silently dropped; `effort:` on a role refuses to overwrite a template another role shares, like `model:` already did.
- Messaging: a dm from the `monitor`, `exec` or `wirescope` system senders no longer carries a "(no reply path)" marker; the system-sender list the delivery trailer and the transcript glyphs use is now one shared module instead of two hand-kept copies.
- Stores and diagnostics: when sessions.json is missing and its .bak is unreadable, the "changes this launch are not persisted" warning logs once per launch instead of once per save; a directory configured as an explicit CLI binary path is now reported as a missing tool on a fast exit instead of a crash.
- Seats: a wire keeper stops on any failure after it starts, a seat that exits during its own spawn reports the exit after the create (never before), a stream seat that comes up without a pid is unwound like any other failed spawn, and a corrupt agent.json no longer breaks a name-collision check.
- Tests: full-engine fixtures no longer seed the shipped skill, prompt and template libraries into every temp registry (a test-only createEngine seam), which is what pushed unrelated restart tests past the slow gate whenever several suites ran at once.
- Messaging and stores: a spilled message's pointer now reports the same byte count as the file's header (non-ASCII bodies used to disagree); an env key named __proto__, constructor or prototype is refused like the matching scope names; the History menu no longer parses every user line of every transcript; a directory on an explicit path is no longer taken for a binary; a session save that failed on disk reports false.
- Stores: when sessions.json cannot be read, seat changes this launch are kept in memory and logged once instead of throwing out of kill/archive/move; New Workspace still opens its window when workspaces.json is unreadable; an env scope stored as null no longer breaks setting a value in it.
- Ticket loop: the slow gate now scopes "tests your branch owns" to the diff against the merge-base with the trunk, so a test file master brought in when you merged it no longer gets your branch rejected for running slow under load.
- Ticket loop: when a verify suite is abandoned (it could not take the test lock, or a newer close superseded it) the loop now kills the runner it left behind instead of letting it queue on the lock; a re-close never leaves two runners for one ticket, and the escalation names why the runner gave up.
- Stores: a settings file Clodex cannot parse is moved aside as `<name>.json.corrupt-<timestamp>` and never overwritten — env-scopes.json, ui-settings.json, workspaces.json and sessions.json used to be silently replaced with defaults on the next save, destroying secret env values, peer tokens, workspace records or session records; a file that cannot be read for another reason makes that store refuse to save instead. `envScopes.set` now reports a failed write instead of ok, and a scope named after an Object.prototype member no longer resolves through the prototype chain.
- Engine: listing prompts with a kind outside the known set no longer enumerates `.md` stems from an arbitrary readable directory on the team half; a Linux headless node now reads the Claude Code policy layer from `/etc/claude-code/managed-settings.json`, so policy-denied tools and locked skills are reported the way they are on macOS; the history menu's "N msgs" counts operator prompts rather than every tool result; a directory named `claude` or `codex` on PATH is no longer reported as an installed CLI; a spilled message's `Size:` header states bytes, not characters.
- Ticket loop: a verify run superseded by a reject and a re-close no longer acts on the new close (it used to reopen already-fixed work or review a stale snapshot); a red suite followed by a slow-only re-measure keeps the first run's failures for the reviewer; a dependency added on trunk after the branch was cut is no longer blamed on the branch; an escalation that gets parked after delivery keeps the ticket held instead of counting as reached.
- Dialogs and Prefs: a sandbox box row's Start/Stop toggle now acts on the box's current state after the main button or the poll changed it (the first click used to run the opposite verb silently); a Create Team failure that arrives after you cancelled the dialog is shown as a toast instead of vanishing; the "Saved KEY." and "moved N · skipped: …" status lines in Prefs survive the list refresh they trigger; cancelling the capture-log Clear confirm leaves the Clear button usable.
- Edit Session with restart: revoking an exec grant now stays revoked after the restart (the respawn used to be handed the pre-edit grants), and a restart that fails keeps the edited plugin list and exec grants like every other edited field; a restarted reviewer seat keeps its `reviewerTemplate` so its round is billed to the right template; switching a seat to a past conversation from the history menu keeps that conversation in the seat's history (cost panel and Discover no longer treat it as foreign), and a failed switch keeps the chosen id; editing a seat whose record is gone now reports the error instead of ok.
- Seats: deleting a live worktree seat whose tree cannot be removed keeps an archived record naming the tree instead of orphaning it; a spawn refused or failed after the PTY started now kills that PTY rather than leaving a second `--resume` of the same conversation running; two windows restoring at once share one wire proxy instead of building two; a seat that exits during its own start-up still reports the exit.
- Renderer: picking /compact, /clear or /stop from a stream seat's slash menu now removes only the slash line and keeps the rest of the draft (and restores it if the command fails); Discover's recent conversations are ordered by last activity again (the sort compared timestamps as strings); a sidebar refresh requested while one is in flight now runs afterwards instead of being dropped, so plugin buttons update right after a change; a peer seat shows its 🔥/❄️ warmth segment again; subagent child rows age out on the clock instead of freezing in their last state when proxy data stops.
- Intents and exec: a narrow exec reply now carries the command's last stderr line even after 2KB of progress output; ticket-watchdog wakes and terminal results no longer carry a false "(no reply path)" marker; a plugin intent handler that throws now replies `error:` to the seat instead of failing inside the host; an exec def using `${TEAM_ROOT}` on a seat with no team is refused instead of running in the app's own directory; `[agent:memory remember]` no longer reports failure for a unit it saved; a reboot whose relaunch throws keeps the seat's scratch marks and is not rate-limited; scratch refusals name the verb you used; a bash session's progress-bar output no longer grows an unbounded line buffer.
- Teams: a ticket worktree's linked `node_modules` no longer reads as uncommitted work on repos whose .gitignore lists only `node_modules/`, so accept can reclaim the tree; a failure after a spawned seat came up no longer force-removes the live seat's worktree; a team create refused for a duplicate or invalid name leaves the fresh root untouched instead of initializing a repo there; an unreadable seat-cost cursor books nothing rather than re-billing the seat's whole lifetime and erasing the other cursors; `role-add … model:` refuses to overwrite a template another role names; `team sandbox status` and `down` no longer create a box for a team that has none.
- Tickets: a solo board (no team) now redelivers or escalates a spec the seat never confirmed, like a team board does; a REWORK verdict that quotes the previous round's must-fix list no longer hands the hand the OLD list; the lead is told a replacement seat is being spawned rather than that the rework already reached it; cancelling a ticket that was never started no longer messages an unrelated hand of that role; accepting a no-branch ticket twice is a no-op with a clear reply; a re-close on a held ticket whose report cannot reach the lead names the hold instead of claiming the ticket is open.
- Messaging: a dm held behind a permission dialog or a compact still parks instead of overwriting the draft you are typing when it is released; `[agent:resend]` to a seat that has since been archived keeps the parked copy instead of deleting it; a second parked message armed while the first's fallback timer is pending gets its own fallback; a seat without a wire tee (Bedrock/Vertex, noWire) that takes its turn after a reboot notice is no longer re-sent that notice; a compact guard now gets its full hold window instead of an older hold's leftover; a stream seat waiting on a hint no longer delivers a queued operator item at turn end; a reboot notice queued for an offline seat survives until the seat resumes.
- Seats: renaming, moving (to a folder or a peer) and a scratch cut now reap the old process's children like archive and delete already did; two renames racing for one name no longer overwrite the winner's record with the loser's; moving a seat to another workspace while it is being respawned is refused instead of silently reverted; a cold respawn that fails no longer leaves the seat refusing every later reload or clear; a respawn whose old process never exits no longer marks the seat's next crash as an expected exit.
- Stores: a case-only template rename (Foo → foo) no longer deletes the template on macOS; duplicate peer ids collapse to the first entry so a token-less Peers save cannot hand one host's token to another; a seat named `__proto__` can no longer set the thinking-strip level on every object in the process; a box config built from the defaults gets its own mounts array; a label-less Azure peer is labelled by its target VM, not its bastion.
- New Session dialog: Enter in the env textarea starts a new line instead of spawning the seat, and Enter on a focused Cancel no longer creates one; ticking Join replaces the default `session-N` name with the `<team>-<role>` suggestion so the seat actually gets its role, and the Create team name follows the folder you pick instead of sticking to your home directory; a template argument containing spaces (`--append-system-prompt "be terse"`) keeps its quoting when the template is picked or edited instead of splitting into separate arguments.
- Sidebar rows: restarting, moving, renaming, reattaching or resuming a seat keeps its fix chip, label, team group, effort/posture badges and stream/wire-off markers instead of dropping them until the next reload; resuming an archived seat that fails to spawn leaves it archived instead of silently un-archiving the record; double-clicking a labelled row's name and clicking away no longer renames the seat to its label.
- Ticket loop: a failure after a merge already landed (for example in the CHANGELOG conflict check) now stamps MERGE FAILED and escalates with the revert command instead of dying on an internal ReferenceError that left an unverified merge on master with no notice; rejecting a ticket clears its previous round's merge escalation so the sweep no longer re-sends it after the rework closes; the MERGED notice says "accepted while the post-merge suite ran" only for an accept that actually landed during the merge; a ticket accepted both before and after its merge records where it merged.
- Export as Template… now carries the seat's io, effort and plugin grants into the template (an exported template no longer re-grants plugins it had turned off) and refreshes the app menu so the new template appears at once.
- Codex seats: the conversation history menu now resolves rollouts by session id and this project's cwd instead of reading one day directory of the shared rollout store, so older conversations are no longer shown as missing and another project's same-day rollout is never offered for resume; the session context menu shows Prompts, Move Session… and Export as Template… for every agent type, including muse.
- The New Session dialog's recent-folder suggestions are per workspace (a folder used in one workspace no longer appears in another's list); deleting a team or saving an agent or skill library entry no longer reports a failure when only the app-menu rebuild after the write threw.
- Seats no longer receive the CLI's per-call "list what you need next" nudge or its secondary reminder: Clodex's shipped env defaults turn both off, since the seat prompts already say when to write and what to request.
- A filed body whose file could not be read the first time is read again when you unfold it again.
- The Tickets pane's quiet refresh keeps keyboard focus on the Feed's Refresh button and the Closed list's Newer/Older pager, and never repaints the Closed or Feed view over an edit you started while it was loading.
- The Files toggle in the sidebar footer lights whenever the side pane is on screen, even when it shows another seat's file (an [agent:file view] from a peer), closes what is showing on a click, and clears when the last seat closes.
- A test run killed at the runner's ceiling no longer names a quoted glob or a directory as the interrupted file.
- clodexctl: `describe node` prints the stored fields at once and the live version after the dial, keeps the tunnel's full reason in an unreachable line, honours --token/CLODEX_TOKEN as `--test` does, and refuses `--current --versions` instead of ignoring the flag.

## 5.88.0 — 2026-09-28 — Layout round 2: a Files toggle, drawer and dock sizing, the Tickets pane as a pane, clodexctl node versions
- clodexctl: `describe node <name>` shows the Clodex version and host the node is running (fetched live; "(unreachable: …)" when it cannot be reached), and `get nodes --versions` adds a VERSION column; the plain listing stays offline.
- The Tickets pane picks its project from a dropdown at the top, in place of the side list that became a sideways-scrolling strip in a narrow pane; each entry carries its open, stalled, backlog and parked counts, and the chips beside the dropdown belong to the project on screen.
- In Conversation and Internals, a filed body ("882 B filed · …") unfolds in place: click the line to read the spilled text there, up to 16 KB, with the file link kept for the rest and for opening it in the viewer.
- The Tickets pane opens on the active session's project (its team's board, or the board whose root holds the session's folder) instead of the first project in the list; a project you pick afterwards stays until the pane is reopened.
- A Files toggle in the sidebar footer reopens the side pane with the tabs you had; it is off when the seat has no files open.
- With the sidebar folded (Cmd+B), the footer keeps every button as a glyph, so Files, Tickets and the other plugin buttons stay one click away like Inbox; a lit background shows which panes are on.
- In the browser, the dock and drawer resize lines are easier to grab: a 10px hit area around the 5px line (Safari, which lacks overflow-clip-margin, keeps the drawer line at 2px).
- The drawer's resize handle sits on its top edge and no longer covers the tabs beneath it.
- The Tickets pane no longer marks closed tickets "stalled": the stall flag is computed for open tickets only, matching what the watchdog can nudge.
- Drag the top edge of the bottom drawer to size it; the height is remembered, and the tall button still flips to 70%.
- With Files and Tickets both open, drag the line between them to share the height; double-click it to even them out.
- The Tickets pane's 15 s refresh is quiet now: it swaps in the new rows only once they have loaded and keeps your scroll position and keyboard focus, instead of flashing "Loading…" and jumping to the top.
- Tickets is a pane now: the sidebar's Tickets button ticks a board + Feed pane on the right, beside the conversation instead of over it. It stays up while you work, refreshes itself while shown, and each window remembers whether it is on.
- The Effort field in New Session, Edit Session and templates is a pick list of the levels the seat's CLI accepts (Claude low…max; Codex and Muse none…ultra) instead of a text box; a saved value the CLI no longer accepts stays selectable and is marked.
- In Conversation, a context compact stands on its own between turns: the ticket or prompt before it no longer folds the compact row and its token drop into its block.
- A run of a single test file killed at the runner's ceiling names that file even when node had not yet written its interrupted line.
- The Tickets viewer's write actions (new ticket, edit spec, assign, close, cancel) work from the browser as they do on the desktop; they used to render and then fail with "plugin method not available on this surface".
- A seat keeps its Conversation / Internals / Screen choice when Clodex rebuilds it (restart, move, Edit Session); a ticket or reply row whose message is one line no longer opens onto an empty body; a long one-line ticket message clips like every other preview and its paths stay clickable.
- In Conversation, opening a folded ticket or reminder turn shows the notice, the agent's reply and its intents, not its tool calls; the fold line still counts them, and Internals shows them.

## 5.87.0 — 2026-09-27 — seats you can read

### Seats show their conversation

- **Agent seats show their conversation.** Claude, Codex and Muse terminal seats open in the conversation view, rendered from the CLI's own transcript, on the desktop and in the browser. Preferences ▸ Appearance ▸ "Agent seats open in" (Conversation, Internals or Screen) sets where new seats start and applies to open ones when saved. Your messages sit on an accent-tinted row; the agent's prose, code, file paths and links render as you would read them; images you pasted show as thumbnails (click for full width); local command output (/context, /cost, /status, /diff, /mcp) keeps its colours.
- **One bar per seat.** A terminal seat's bar carries the CLI's status as chips on the left — the permission mode (click to cycle on Claude, to toggle Plan on Codex, with Codex's `Bypass` / `Read-only` posture folded into it), Claude's background-task count, Codex's startup warnings (click to open them) and the seat's effort level — and on the right the **Conversation · Internals** switch, a **?** that opens help, and a **Screen** toggle. A stream seat's bar has the **Conversation · Internals** switch and the **?** only. The view is per seat; ⌘⇧T (View ▸ Screen) toggles the active seat's screen.
- **Conversation and Internals.** Conversation shows your messages, the agent's replies and the messages it sends, and ends each exchange with a one-line summary (time, tools, errors, files changed) that opens the tool calls behind it. A turn driven by a ticket notice, a hand's report, a reminder or another machine input folds to one line (sender, ticket chip, first line, duration · tools · injected); click to open it. A turn where the agent shouted or dm'd stays open. Internals shows everything: each tool call with its result, messages from Clodex and other seats as sender cards, the seat's own subagents' reports, and intents with their fire / inert / filed marks. Every ticket phase — a notice from the loop or a hand, a runtime reply, the seat's own task verb — reads the same way: ticket number, state, one-line message, with the full text behind a click; an intent whose body is one short line shows it beside its label.
- **A Clodex message box replaces the CLI's input row** while the CLI is waiting for you: Enter sends, Shift+Enter adds a line, Esc interrupts, `/` shows the CLI's own command menu as a list, and a pasted image goes to the CLI as an image (in the browser it is uploaded to the Clodex host and kept for 24 hours). When the CLI shows a picker, a dialog or a running turn, its terminal opens under the conversation; the Screen toggle on the seat's bar (⌘⇧T) shows the whole screen.
- **You can see that a message got through.** A message typed while the agent is working appears at once marked `queued`, turns `delivered` when the CLI hands it to the agent, and `✓ read` when the agent's next action follows it. While a turn runs, a row at the bottom shows the elapsed time and the CLI's own status line, and says "Waiting for you" on a permission prompt. A compact is one row — "compacted 156k → 16k tokens · manual · 27s" (Codex and Muse: "Compacted in 27s") — and the seat's sidebar row shows an hourglass with the elapsed time while it runs.
- **Help opens on "Clodex at a glance"**, one screen on seats, views, the message box and tickets (F1, or the ? on a seat's bar).

### Stream seats: an agent with no terminal

- **New: stream seats.** Tick "Stream seat — no terminal" in New Session ▸ Advanced, in Edit Session (applies at the next restart), on a template, or per role with `[agent:team role-set …]`: Clodex runs Claude (`claude -p`), Codex (`codex app-server`) or Muse (`muse serve`) over the CLI's stream protocol, and the seat is its conversation view and a message box. It takes dms, ticket deliveries, reminders and exec results (queued behind what you typed and delivered when the turn ends or reaches a tool call), shows permission prompts as cards with the CLI's own choices, answers `/` with the CLI's commands (Codex and Muse: compact, clear and stop), takes pasted or dropped images, edits with the terminal's Ctrl-U / Ctrl-K / Ctrl-W / Ctrl-A / Ctrl-E, and survives restart, relaunch, unarchive, retry and resuming a past conversation. In the sidebar its chip is round; a terminal seat's is square.
- A stream seat whose CLI never answers the opening handshake is flagged after 60 seconds, with the CLI's stderr in the log, instead of looking busy forever.
- Ticket seats and reviewers can be spawned as stream seats; a stream seat receives its team roster and open tickets at boot like a terminal seat.

### Teams and tickets

- **Tickets is on by default, with a Feed**: the board of open and recently closed tickets, and a time-ordered feed of every filing, review, merge and acceptance, filterable, in the desktop app and the browser. An install that already turned the plugin off stays off.
- **Every ticket keeps its history.** Each transition (filed, started, assigned, reported, verdict, rejected, respec'd, merged, merge-failed, verify-hold, nudged, accepted, cancelled) is recorded with who and when; the Tickets viewer's ticket read returns it. Tickets filed before this release gain the list from their next transition.
- **The loop merges into the team's trunk**, not a hard-coded `master`: the repo's default branch unless set in the roles editor or with `[agent:team trunk <branch>]`.
- **Seats have an effort level.** Set it in New Session, Edit Session, a template, or per role with `[agent:team role-set <role> effort:<level>]` — the CLI's own values (Claude low…max, Codex and Muse none…ultra); `default` leaves the CLI alone. Reviewers honour it; the sidebar hover card shows it.
- `[agent:task add]` refuses a title that matches an open ticket and names it; add `dup` to open a second one deliberately.
- Verdict messages open with `[ticket tN ACCEPT|REWORK]`, and done / cancel / reassign notices delivered as attachments keep their `[ticket tN …]` marker.
- Rejecting an ACCEPT verdict cancels the merge it queued and sends the rework through a second review instead of merging the pre-rework commit.
- A rejection and the must-fixes added after it reach the seat together, even when its Enter was eaten, the seat was busy, or the delivery had to be retried.
- The loop survives a relaunch mid-flight: an interrupted verify resumes, a deferred merge is picked up again, a merge that already landed no longer shows as waiting, and a lead's reboot waits for an in-flight merge and its suite.
- A merge that finds a suite running waits up to 20 minutes for it (was 5); a verify suite that hangs is killed and the report names the hung file.
- A merge escalation sent to a lead whose queue already holds a message is parked and delivered instead of lost.
- The tickets board refuses to overwrite a board file it could not read; a missing board is still created.

### Voice

- **Voice is per seat.** Each seat is on or off (Hold mode is gone, and so is the Preferences mode selector); the 🎤 button on the session bar above the seat sets it and whether replies are read aloud, on Claude, Codex, Muse, stream and shell seats alike. Clodex no longer reads or writes `~/.claude/settings.json` for voice, and every seat it spawns has the CLI's own recorder off.
- Dictation starts from the external tap or by pressing space on an empty prompt; the words appear in the message box or the CLI's input as you speak, corrections rewrite the end of the line, and ending with the trigger word removes it and sends — with no keystroke. Typing during a dictation leaves the line to you.
- A second dictation right after the first now records, and the dictated-message note an agent receives says the message is above it, where it actually is.
- The "Re-arm tap mode when a session finishes its turn" and "Also submit while macOS dictation is still holding the words" preferences are gone; hands-free submit on a spoken phrase stays.

### Sidebar, files and terminal

- **Files open in a side pane** instead of a popover: tabbed (up to 12 per seat), resizable with the width remembered. Every file link, the inbox, the IPC log and `[agent:file view]` land there; an operator's unsaved edit is never overwritten by an agent's change.
- **Cmd+B folds the sidebar** to a rail of status dots and one-letter monograms; the fold is remembered.
- An agent seat whose CLI exits on its own (Codex after upgrading itself) stays in the sidebar as an exited row; click it to resume.
- Hovering a seat shows its effort level and approval posture, and whether it is a terminal or a stream seat.
- Preferences ▸ Appearance ▸ "GPU-accelerated terminal (WebGL)", off by default; a lost WebGL context falls back silently.
- A Codex terminal seat links only a transcript started after you first typed into it, so two seats in one folder no longer share a conversation.

### Web UI and phone access

- The browser gets the conversation view on terminal seats, image paste into a seat's message box (uploaded to the Clodex host), the sandbox dialog's Choose… and Add Folder… (typed host paths), and Unregister in Manage Plugins.
- Phone access: a message can carry up to five images (png, jpeg, gif, webp, 5 MB each) — inline to a stream seat, as file paths to a terminal seat; the session list says which kind a seat is; filed images list by name after a relaunch; a write failure answers 500, not 404.

### Reliability

- A second message arriving at a seat in the moment its previous one is submitted is delivered with that turn instead of lost, for every kind of message, and a delivery diverted by the turn-start window is never counted as delivered.
- A restart waits for granted exec runs still in flight (up to 10 minutes); a run interrupted by the restart returns to its seat as a failure line.
- `clodex-run-tests` queues behind a running suite (up to 15 minutes) instead of failing after 30 seconds, and a test that never finishes fails by name within two minutes.
- Wire: a long intent body already shown to the model stays in full until a compact, a new session or an hour idle, so the cached conversation is no longer rewritten (52–90k tokens per collapse, measured); an expanded body stays expanded across a restart. Each request keeps a seat's two newest long bodies in full, and ticket hands and reviewers keep their newest one.
- Scratch marks: a bare `[agent:scratch cancel]` drops the most recent open mark, and several labeled scratch intents in one reply are each answered. `[agent:scratch begin|mark]` open at once on a stream seat.
- The agent prompt now says `[agent:remind …]` takes a greedy body closed by `[agent:end]`.
- Sandbox: Muse logs in inside a box without a keychain and keeps its sessions and caches on a persistent host-bound data dir.
- Muse stream and terminal seats route through wirescope.

## 5.86.0 — 2026-09-23

- Restart: a queued relaunch (menu or `[agent:reboot]`) now also waits for the operator to be quiet: no terminal keystroke for 10 seconds, then the usual 10-second all-idle window, so it never drops the windows mid-sentence.
- Bash guard: every Claude seat is now refused a pattern kill (pkill, killall, xargs kill, kill of a process group or -1) with the pid-first correction in its own context; kill by pid stays allowed.
- Tests: the wirescope supervisor's adoption and restart rows no longer spawn listeners or shell out to lsof and ps; they drive canned output through an injected exec dep, and the one real-listener smoke test binds port 0.

- Spill guard: an agent that types Clodex's transcript stand-in (the runtime note or a `@spill:` pointer) as an intent body is now told, in its own context, what it copied, that Clodex wrote it, and the exact form to emit instead.

- Spill: every long intent body is filed; each request carries the two oldest filed bodies in full as examples and the stand-in for the rest, so a host relaunch no longer grants fresh uncut bodies and a compact promotes the next two automatically.

- Spill receipts: a long intent body an agent typed is no longer reported to it as removed. On the wire the turn keeps the intent head and `[agent:end]` around a `[Runtime note: Clodex filed this body in full; it is not carried in the transcript.]` marker, and only the ordinary confirmation follows — an agent copying that marker as a body is bounced like a typed pointer.
- Muse seats: two seats spawned within a minute against a data home that refuses the registry each link their own transcript at the deadline (candidates are keyed on creation time, oldest first); the transcript-age filter tolerates 1-second filesystem timestamps.
- Ticket hands: the spec injected into a freshly spawned seat no longer lands as pasted text with its Enter swallowed — the first inject waits the same settle the boot drain does, and a unit that produces no turn gets one Enter nudge within seconds instead of a duplicate spec after 90 s.
- Spill receipts: the note an agent gets after a long intent body is cut from its transcript now says the body it wrote was removed to save context, before saying where it was filed — so an agent's own history shows that an action was typed there, instead of a confirmation that appeared on its own.
- Muse seats: a turn that ends without a reply (the agent stayed silent) now returns the seat to idle — before, it stayed 'working' for good, which parked every dm to it and blocked Restart When Idle and `[agent:reboot]` for the whole app.
- Ticket loop: a reviewer's ACCEPT whose MUST-FIX slot reads "(empty)" or "(none blocking)" merges like "(none)" instead of escalating to the lead as a contradiction.
- Muse seats: a prompt is one request instead of three — the seat overlay turns off the workflow trigger and the reminder roster, and drops the workflow tools from the catalog.
- Scratch episodes and seat restarts: a message still being delivered when the seat's process is recycled — a ticket-loop MERGED notice landing on the turn end that closes an episode, a dm mid-write — is parked again and reaches the respawned seat, instead of dying with the process.

- Sandbox and peer-box images, the peer deploy script and the New Session tool check now install or offer the Muse CLI alongside Claude and Codex; Muse credentials persist across box recreation like the other two.
- Muse seats: skills a template injects (library skills and plugin bundle skills) now appear in `muse skills list` and the TUI's skill roster as user-scope skills, instead of only being catalogued in AGENTS.md.

## 5.85.0 — 2026-09-23
- Muse seats: when the CLI never registers its session (a data home it refuses, e.g. under /private/tmp), Clodex links the newest transcript written after spawn instead of leaving the seat unscanned.
- Muse seats: a fresh seat no longer pays a Meta request at spawn — create is immediate; the transcript links within about half a second once the CLI registers its session.
- Muse seats honour a template's `disabledSkills`: the list (or `"*"`) becomes `skills.activation` in the seat's own config overlay, and the New Session dialog / template editor list Muse's skills from `muse skills list`.
- Muse skills: a template naming a skill by directory name opens correctly in the template editor; a failed `muse skills list` is retried on the next seat instead of cached.
- Teams: removing and re-adding a built-in role (lead, reviewer) keeps the account it had, and every role save / remove / re-add from the Teams popover writes one line to clodex.log naming the role and the fields it changed.
- Teams: the sandbox copy of a manifest no longer carries removed-role account labels into the box.
- `opus` now means Claude Opus 5.5 (`claude-opus-5-5[1m]`): the `[agent:team role-set model:opus]` alias and every shipped team template (`clodex-team-hand`, `clodex-team-lead`, `clodex-team-reviewer`, the default-kit `hand`/`lead`) pin the new id. A library template you edited by hand keeps its pin; re-derive it with `role-set model:opus` to move it.
- Spill tee: where a filed turn behind a system row leaves no intent head to keep, the request now carries a one-line third-person note instead of a bare `[agent]` token, which one model had copied back as an empty reply.
- Billing: Opus 5.5 (`claude-opus-5-5`) is priced at its own rates (standard and fast) instead of falling back to Opus 5's by prefix.

- The team reviewer can be a Muse seat: it runs under a `:read-only`-derived permission profile with approvals off (`clodex-team-reviewer-muse` ships).
- Muse Code (Meta's `muse` CLI) is a third seat platform: New Session ▸ muse, `clodex-team-hand-muse` / `clodex-team-lead-muse` ship, the Clodex prompt rides the seat's own config dir (no repo write), routing through wirescope when the proxy reports `capabilities.muse`.
- Internal: the adapter table (`cli-adapters.js`) now declares posture as an argv array, a transcript reader id, the config dir a CLI writes into its cwd, and a warmth capability; restore and the worktree gitignore resolve the seat platform through the table. No behaviour change, except that a Codex seat whose env names a `CODEX_HOME` that does not exist is now refused at spawn, like a missing Claude account dir.
- Terminal: a spill receipt row (`N KB of prose filed at …`) is painted green with its own scrollbar tick, so a body Clodex filed on the agent's behalf is visible without reading; the path stays a click-to-peek link.

- Teams: the cold reviewer can run on any platform whose adapter declares a read-only cap — point the reviewer role at a template of that platform. Codex reviewers run under Codex's OS-enforced read-only sandbox with approvals off (`clodex-team-reviewer-codex` ships in the library); Claude reviewers are unchanged; a platform without a cap is refused before a seat is minted.
- Internal: transcript parsing is one reader per platform (`transcript-readers.js`); Muse Code transcripts parse.
- Template editor: the platform list comes from the adapter table (`cli-adapters.js`), and the dialog's per-platform fields are gated by that table rather than by literal type checks; Team roles shows the platform of the template each role names.
- Internal: one adapter table (`cli-adapters.js`) now declares what differs between Claude Code and Codex seats — model aliases, account env, parking, the dialog's field set. No behaviour change, except that a seat template naming a type Clodex does not know (anything but claude/codex) is now refused at `[agent:spawn … template:]` instead of being run as a command.
- Keep-warm: after a declined ping (429/5xx/transport) the keeper retries every 15s instead of 60s until the ping lands or the prefix goes cold, so a multi-minute upstream outage inside the 5-minute margin no longer exhausts the attempts and lets a large prefix expire.
- Teams: a role whose template is a Codex template now gets Codex seats on every dispatch (the type used to come from the lead's session); `clodex-team-hand-codex` and `clodex-team-lead-codex` ship in the library; `model:` on a Codex template takes a model id (no aliases); `account:` is refused on a Codex role for now.
- Phone-access `filePeek`: a file behind a non-traversable directory inside the seat's tree answers `unreadable` (500), not `not-found`.
- Phone-access file view: `filePeek` returns an integral `mtime` (a fractional value made strict JSON decoders reject the whole reply); a non-traversable ancestor answers `outside` (403) rather than `unreadable` (500); a confinement root itself and a dangling symlink inside cwd answer `not-a-file` (400); the codeless "no such session" 404 is now contractual.

- A sandbox box is now owned by the Clodex instance that composed it: `up`, `rebuild` and `down` refuse a box whose docker project was created by another instance's compose file (`code: foreign`), and the Sandboxes panel shows such a box read-only with its owner's path — a second Clodex on the same Mac can no longer stop the first one's live box through a same-named row.
- Each sandbox box gets its own web-console token, minted into its `auth.env` beside the peer-wire token and recorded as `webToken` in the team's `sandbox.json`; the Teams ▸ "<team> — sandboxed" menu row opens the console authenticated. The box no longer inherits `CLODEX_WEB_TOKEN` from the host process's environment.
- Sandbox: agent seats start again in a team box — the per-seat `run/` dir (agent socket) is the real dir on the box's tmpfs once more, with `sessions/<seat>/run` linking to it; since 5.83.x it was a link the other way and the socket landed on the bind mount (`listen ENOTSUP`).
- Phone and web clients can now see the files an agent references: `files` lists a seat's spilled intent bodies, handoffs and inbound message spills as `filed[]`, `filePeek` takes a byte range and answers with machine-readable error codes, reads over the phone-access server are confined to the seat's cwd, its spill and message directories and the project's task artifacts, and a `filed` event on `/api/events` says when a new one lands.

## 5.84.0 — 2026-09-21 — Spill: the transcript keeps a receipt, the model never sees it
- **Fixes a 5.83.x regression**: with the spill option on, an agent could imitate the `@spill:<id>` pointer it saw in its own history and type it as a body, so specs, dms and memory saves were silently lost. The pointer is now removed from every API request (the model never sees one), a typed pointer is refused on every verb with a bounce naming the action that did not happen, and the terminal stub is a plain `filed at <path>` line.
- `[agent:context compact|clear|reload]` handoff bodies are no longer spilled by the wire tee: the compact or clear discards them anyway, so the file, the transcript stub and the request-side cut bought nothing. The handoff itself still reaches the resumed agent as `Continue from your handoff: @<path>`, unchanged.
- `[agent:context clear]` on a seat whose Clodex instructions changed since it booted now restarts the CLI on a fresh prompt instead of typing `/clear` and staging the change as a reminder: a clear busts the cache prefix either way (the `/clear` block moves the CLAUDE.md message), so the regenerated prompt costs cents and the seat stops carrying the diff. A seat with nothing pending still gets a plain `/clear`.
- A compact whose seat has a pending instruction change now respawns the seat with `--resume` and a freshly generated prompt the moment the summary lands, instead of staging the change as a reminder: the first request after a compact is written cold either way, so the regeneration is nearly free and the seat runs the current prompt with its history intact.
- A spilled body's stand-in in the terminal now reads `<head> <first line> — 5.2 KB filed at <path>` instead of a bare `@spill:<id>` token; the path is clickable and the file name is unchanged. The model never saw either.
- Long intent bodies written in reply to an injected turn (a dm, a reminder, a ticket or exec notice) are now spilled like any other: the request editor keeps a one-line placeholder where such a turn's only content was a stub, instead of leaving the whole body in the transcript. Before this, a lead's ticket specs — almost always written in reply to a notice — never spilled at all.
- An agent that types a `@spill:<id>` pointer as the body of ANY intent — a memory save, a context handoff, a ticket accept — is now told that action was NOT performed and asked for the full text, instead of the pointer being stored or acted on verbatim. Before, only the verbs whose bodies Clodex spills checked for this, and a memory unit saved as a dangling pointer was delivered to every later session as if it were the fact.

- An agent whose Clodex instructions changed while it was running is told the full change again after a compact instead of never: the frozen prompt is now baselined on what the CLI is actually running (its own transcript snapshot), and a compact no longer marks the seat as up to date.

- Spill pointers, receipts and runtime notes that earlier versions wrote into an agent's transcript are now removed from every API request before it leaves the box, so the model never sees its own stand-in again; the transcript on disk and the terminal are unchanged. The transcript now keeps a short `@spill:<id>` pointer where a long body was filed — clickable in the terminal — and a pointer typed by an agent in place of a body is refused as not executed.
- Compact summaries are no longer spilled: an automatic or Clodex-triggered `/compact` counted as a non-human turn, so the tee filed the CLI's whole summary as end-of-turn prose and left the transcript's summary slot holding only a runtime note. The summarization request is now recognised and passes through the tee untouched.
- A long intent body is now removed from the agent's transcript entirely instead of being replaced by a receipt sentence, and Clodex confirms the filing in a note on the agent's next prompt; agents were copying the receipt shape and emitting it instead of the body. Intents are read from the unspilled stream, so the removal never changes what was delivered.
- The IPC Traffic log now shows a row for every spill the wire tee files (`clodex → <agent>: <head> (N B) filed at <path>`), and the path is clickable — it opens the spilled body in the file viewer. Until now a spill was visible only in the agent's own prompt ack.
- Scratch episodes gain NAMED rewind points: `[agent:scratch mark <label>]` sets one, `[agent:scratch rewind [<label>]] <note>` cuts back to it (bare = most recent; an empty note records a negative result), `[agent:scratch cancel <label>]` drops one. Marks below a cut survive it and the rewound label is re-armed at the cut, so a seat can return to the same point repeatedly; each rewind's cost row carries the label. The operator can set one too: right-click a Claude row ▸ "Scratch mark…" and give it a label — the seat is told in its own transcript and can rewind to it like one of its own.
- **Scratch episodes** — a Claude seat can emit `[agent:scratch begin]`, read and reason freely, then `[agent:scratch end] <summary>`: Clodex cuts the episode out of the transcript, respawns the seat on the same session and hands the summary back as a user turn, so only the conclusion is carried and the session compacts later. Refused, never guessed: a cut that would orphan a tool call, span a compact, or drop an operator message bounces with the reason — and for that last one `[agent:scratch end replay]` cuts anyway and re-delivers each message after the summary, so a seat that gets dms all day can still close an episode without losing them.

## 5.83.4 — 2026-09-20

- A ticket's cold reviewer now receives the diff attached to its first turn instead of being told where to find it, so a review starts on the code rather than on two file reads.
- Keepalive pings are no longer held back while the wire proxy waits to see whether a reply's last text block is really its last: a long server-side pause after a block boundary keeps the connection visibly alive, and a spill that fires exactly at a block boundary is forwarded there instead of behind it.
- The plan-quota chip in the header now reads the way statuslines do — `5h 26% (3h0m) · 7d 86% (4d16h) · 7d Fable 84% (4d16h)` — with each window's reset time inline instead of only in the tooltip.

## 5.83.3 — 2026-09-20

- Right-click ▸ "Move to Workspace…" moves a session to another workspace window without restarting it — the terminal keeps running and its output is waiting when the other window shows it.
- Compact nudges are now per model: every model is nudged at 150k tokens (escalated at 200k), and Fable 5.1 — whose cache reads are cheap and whose compacts are expensive — at 200k (escalated at 250k). Settings shows the Fable row read-only under the baseline boxes; a per-model row in ui-settings.json still overrides it.
- Long messages between seats (`dm`) and ticket reports (`task done`) now spill to a file the same way long ticket specs do: the sender's transcript keeps a one-line pointer instead of carrying the whole text on every later turn, and the recipient still gets it in full. Same 800-byte floor, same Settings switch.

## 5.83.2 — 2026-09-20

- Move to Peer… now checks the far folder before anything moves: a path that cannot exist on the peer (its parent folder is missing, or it points into Clodex's own data) is refused in the dialog with the seat still running, and when the peer runs a different OS the folder is pre-filled with its home directory swapped in.

## 5.83.1 — 2026-09-20

- On a turn started by a Clodex-injected message (a peer dm, a ticket or exec reply, a reminder), an agent's trailing prose — or a reply with no intent at all — is spilled to a pointer file instead of being cached and re-read on every later turn. Anything you type or send from the panel is answered in full, and narration before a tool call is never touched.

## 5.83.0 — 2026-09-20

- Right-click ▸ "Move to Peer…" moves an agent to another peer: its transcript, memory, messages and reminders travel with it and it resumes there under the folder you choose. The original stays archived here as a backup, and the dialog names what does not travel (exec grants, privileged intents; the account is matched by label on the far box).

## 5.82.3 — 2026-09-20

- Every session now has one home, `~/.clodex/sessions/<name>/` — its runtime files, messages, notices, prompt cache, spill files, monitors and memory all live there, with the old `~/.clodex/<kind>/<name>` paths kept as links. Renaming a session moves that one folder; deleting it removes the folder and its links; right-click ▸ "Reveal Seat Folder in Finder" opens it.

## 5.82.2 — 2026-09-20

- Fixed: a `task add`, `shout` or `context` body whose reply ended on `[agent:end]` with no newline after it was not spilled — the whole body reached the screen and the recipient's context.
- Fixed: the "Let agents run commands inside a session open in my terminal" and "Spill long intent bodies to files" Settings checkboxes showed unchecked after a relaunch even though the setting was on.

## 5.82.1 — 2026-09-20

- After a compact, clear or reload, the handoff file an agent resumes from now ends with a generated snapshot — host version, master head, team roster and the open ticket board as they stand at resume — so its first turn starts on the work instead of on re-checking the board.

## 5.82.0 — 2026-09-20

- The operator inbox intent is now `[agent:shout]` (was `notify-user`; the old spelling no longer parses). A seat or template whose intent checklist already granted the old verb keeps the grant — nothing to re-tick. Agents no longer receive an acknowledgement for a successful `task done`, and their instructions now say that a turn answering a machine message ends with its intents — no status prose.
- Long `shout` notes are spilled to files like specs and handoffs are, and a spilled body now keeps its first line in the terminal beside the `@spill:<id>` pointer, so the transcript still says which spec or note it was.

## 5.81.0 — 2026-09-19

- Spilling long intent bodies to files is now on by default, and the Settings switch applies to every running seat from its next turn — no restart needed to turn it on or off.

## 5.80.0 — 2026-09-19

- Long intent bodies stay out of the transcript. With "Spill long intent bodies to files" on (Settings, off by default, applies to seats started afterwards), an agent's long `task add`, `task respec`, `task reject` and `context compact|clear|reload` bodies are saved to a file as the agent writes them and the terminal shows a one-line `@spill:<id>` in their place — click it to read the body — while the recipient still gets the whole text. Every later turn of that agent carries the pointer instead of the spec. Independently of the option, a long compact/clear/reload handoff now reaches the fresh context as an attached file instead of being typed into the terminal.

## 5.79.0 — 2026-09-19

- An agent's `[agent:term exec]` now runs inside an open ssh session — and
  inside `sudo -i`, `su`, `docker exec`, `kubectl exec`, or a nested shell — so
  a remote box can be configured through one session instead of an `ssh` per
  command: the command runs in the far shell, and the agent gets its exit code
  and output as for a local command, with the report naming the session it ran
  in. Off by default; switched on in Settings ▸ Terminal. A remote editor,
  pager or other full-screen program, and any program that is not a shell,
  still refuses by name and nothing is typed into it.
- A busy terminal refusal names the program holding the tab by its command word
  only when command reporting is set to ask-only, and shows the full command
  line only under full reporting.
- wirescope is vendored at v0.6.69: the Preferences capture-logs control and
  the session report answer promptly on long sessions, including right after
  a restart, and a cache-bust card names its cause — a CLI upgrade, or a
  prompt change with the block that moved and by how much — instead of a
  generic hint.

## 5.78.0 — 2026-09-19

- The bottom drawer remembers, per seat, whether it was open and which tab it showed, so switching to another seat no longer carries the terminal or activity deck along; the tall setting stays shared.
- A headless deploy from the peer wizard now records each attempt's outcome in the log; the fix-with-an-agent session becomes the active tab when it opens, carries a "fix" chip naming the box it works on, runs in a scratch directory of its own instead of the home folder, and archives itself once it reports the deploy succeeded; the deployed box keeps its settings file private, and a Linux node's startup diagnostics no longer mention the macOS-only spawn helper.
- Deploying a headless node to a Linux box that has no Node.js now installs a user-local Node 22 first, a box whose Python venv or session linger can be set up without root no longer stops to ask for sudo, and the fix-with-an-agent session says where it is working and posts its outcome to the inbox.
- When a terminal command is refused because the tab is busy, the refusal now names the command that holds the terminal.
- A note a sandbox seat raises with notify-user now stays in that box's inbox as well as reaching the desktop inbox; the box copy is marked read once the desktop has it.
- The context and cost popovers and the Preferences capture-logs control stay usable on long sessions: composition renders before the utilization scan, the cost view shows the report's verdict and waste levers instead of a per-request chart, and a slow proxy answer keeps the last good one on screen.
- A test outside a ticket's diff tripping the suite's slow gate no longer rejects the ticket or reverts its merge; the loop records the test and carries on.
- wirescope is vendored at v0.6.68: the context popover's utilization scan no longer stalls a long session's proxy, and it reports tool use since the last compact alongside the lifetime count.

## 5.77.0 — 2026-09-18

- Exec command payloads may declare array fields, which `clodex-commit`'s file list needs.
- A loop escalation wakes the lead instead of waiting for its next turn, and the release script retries a failed GitHub asset upload.
- `clodex-commit` handles file names with glob characters or non-ASCII, and its refusals stay readable on a wide index; the slow-gate digest preserves its run for the report; a re-run review round no longer inherits the previous attempt's delta diff.

## 5.76.0 — 2026-09-18

- Cold reviewers read less: the review diff carries 20 lines of context per hunk, and a second round gets a delta diff of what changed since the first.
- Team seats spend fewer turns: exec start and progress notices ride with the seat's next turn instead of waking it, the test digest names a slow-gate trip as not a failure, and a new `clodex-commit` command ratchets, stages named files and commits in one step.
- Hands get two built-in subagents, `clodex-redproof` and `clodex-locate`, so a red-proof or a lookup is one spawn line instead of a written-out protocol.

## 5.75.0 — 2026-09-17

- **`clodexctl exec` waits for the whole turn.** The wire's activity event now reports a turn end only when the agent actually stops, so `exec` (and the in-app console) returns with the full reply instead of settling on the first tool call.
- **Relaunch returns you to the tab you left.** Each workspace remembers its active session and restores to it, and peer sections no longer paint ahead of your own sessions during startup.
- **Help lives inside Clodex.** Help ▸ Clodex Help (⌘⇧/) opens the guides, recipes and reference with a page list, search and cross-links, in the desktop and the browser GUI alike; agents read the same pages from any node with `clodexctl get docs`, `get doc <name> --section <heading>` and `get docs -q <terms>`.

## 5.74.0 — 2026-09-17

- **Every closed ticket is one click away.** The board's done and cancelled counts open a paged list of every closed ticket, newest first, filterable by outcome, and each row opens that ticket's full history.
- **Voice controls know when a machine cannot hear.** On a node whose Claude CLI cannot record, the voice button and popover disable themselves and say why, instead of switching on a voice mode that can never listen.

## 5.73.0 — 2026-09-17

- **Closed tickets keep their history.** Every review round's report, verdict and must-fixes stay on the ticket, and the tickets viewer opens any past ticket to read what was asked, what was reviewed and what changed after a rework, with search across every ticket, past and present.

- **A hand's own test run no longer fails on a slow test.** An unlocked, own-scope run cannot tell a slow test from a busy machine, so it reports the timing and passes; the merge gate's locked run still enforces the six-second bar.

## 5.72.0 — 2026-09-17

- **A reviewer that writes its verdict as plain text is told to emit it.** When a cold reviewer's turn reads as a verdict but carries no `[agent:review-done]`, Clodex nudges it once to re-emit the verdict through the intent, so a review no longer waits on someone noticing.

- **The sidebar's Find bar folds away.** The search box and its four filters now sit under a Find header that collapses like a session group, and remembers its state per workspace; folded, the header shows the criteria in effect, so a filtered list never looks like a short one.

- **Restarting a headless node that nothing would bring back is refused instead of fatal.** The peer Restart button and the web view's Restart Clodex… decline on a headless node with no supervisor (`CLODEX_SUPERVISED` unset) and say what to set; on a supervised node the web view's Restart Clodex… now restarts it.

- **The clodexctl tab is in the web view too.** The drawer's clodexctl console now shows in the browser frontend, with the same verbs as the desktop; it runs in the Clodex process, so the browser never sees a node token.

- **The console tab speaks node.** The drawer's `ctl` tab runs the same `get nodes`, `describe node`, `create node`, `delete node` and `use node` as the terminal clodexctl, and a resource verb handed a name where it expects a resource word now suggests the command you meant (`use murmurfi` → `did you mean: use node murmurfi`).

- **Clodex optimized keeps newly synced skills off.** A skill that appears after you chose your defaults (the CLI's account-synced skills, a plugin you install later) starts unchecked; an older explicit skill default is upgraded to that rule on first load, keeping exactly the skills it had enabled.
- **`upgrade node` and `undeploy node` recognise a helm node by its transport.** A kubectl node saved before clodexctl recorded deploy flavors no longer needs a re-deploy first: both verbs infer helm from the transport, and a successful upgrade stamps the record for next time.
- **Ticket hands run only their own tests.** `clodex-run-tests` takes `scope: "own"`: it runs the test files the branch changed, the tests of the modules and resource files it changed and the repo-wide source-shape checks, and skips the suite lock unless a selected file binds real ports. The full suite stays the merge gate's job. A branch that changes the test wrapper itself is measured by its own copy.
- **The CLI's bundled skills stay out of every seat.** Clodex now ships `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1` in its default env, so the workflow skills the Claude Code binary carries (init, review, simplify, security-review and the rest) no longer land in each agent's prompt. Plugin skills, account-synced skills and a project's own `.claude/skills/` are unaffected; the seed adds the key to the global scope once, and an operator who wants them back edits it there.
- **The test suite refuses slow tests.** A test that runs past six seconds fails the run unless it is listed in `test/slow-tests.json` with the mechanism it waits on, and the two heaviest fixtures now seed the shipped library once per file instead of once per test.
- **`clodexctl logs` gains `--since` and `--timestamps`, and `logs node` tails the node's own log.** `--since 30m` (or an ISO time) keeps only newer turns, `--timestamps` prefixes each turn with its wall-clock time, and `logs node` prints the engine's own log so a headless node can be checked without a shell on it.
- **A modern chrome around the terminal.** The sidebar, dialogs, popovers, toasts and status bar move to one token set with dark and light palettes, quieter borders and a consistent type scale; every dialog gains a close button that behaves exactly like Escape. The terminal pane itself is unchanged.

## 5.71.0 — 2026-09-17 — clodexctl speaks kubectl

- **One resource grammar for the node API and `clodexctl`.** Every command is now `<verb> <resource> [name]` over the nouns a Clodex node has: `sessions`, `workspaces`, `peers`, `teams`, `tickets`, `sandboxes`, `agents`, `worktrees` and `catalogs`. Someone who knows the nouns can guess the command; `clodexctl api-resources` lists what the node in front of you serves.
- **Reads.** `get <resource>` and `describe <resource> <name>` cover all nine resources, with `--team`/`--state` on tickets and `--repo DIR` on worktrees (a new read-only `GET /api/worktrees?repo=` route lists a repo's git worktrees). `get` takes `-o json`, `-o yaml`, `-o wide` or `-o name`, the other read verbs `-o json` or `-o yaml`; streaming output under `-o yaml` is a `---`-separated multi-document stream. `ctx current` prints the active context name.
- **Session operations are session subresources.** Transcript, query, attach, control, input, resize, dm, restart, args and skills all live under `/api/sessions/:name/<sub>`, and kill is `DELETE /api/sessions/:name`. The old top-level routes are gone with no alias. A peer running an older Clodex is marked in red in the sidebar and offered Update Clodex instead of a stream that would silently fail; a newer `clodexctl` against an older node fails with one line naming the upgrade.
- **Writes read as resource verbs.** `create session`, `delete session`, `patch session`, `restart session`, and `restart node` for the engine itself. `run` and the old `exec` merged into one `exec` (asks and waits by default; `--pty` types into a live terminal), `send` became `dm`, and `skills`/`args` became `get session <name> --subresource skills|args|transcript`. Each removed spelling exits with a one-line pointer at its replacement.
- **Deploy verbs take the same shape.** `deploy node <name> --ssh user@host | --ssm i-INSTANCE | --docker | --helm | --fargate`; `undeploy node <name>` reads the flavor and the teardown target from the saved context rather than a typed token; `upgrade node [ctx]`. The positional is always the context name.
- **Nodes are a resource too.** The nodes `clodexctl` can talk to (what used to be contexts) are `get nodes` (`--current` for the active one), `describe node <name>` (`--test` opens the transport and says hello), `create node <name> --url|--ssh|--ssm|…` (`--import` seeds them from the local GUI), `delete node <name>` and `use node <name>`. The `ctx` family is gone; each old spelling prints the new one and exits 1. Node output never carries a token in any format.
- **The node resource document is version 2.** `GET /api/resources` now reports version 2, reflecting the route moves above; `clodexctl` gates on which resources a node serves rather than on the number, so a node still serving version 1 keeps working with the verbs it has.
- `clodexctl exec <agent> "…"` and `logs -f` work on sessions with a long history: both now follow the transcript by sequence number instead of by count, so an agent that has been running for a while no longer answers with silence, and `logs -f` keeps following across a session restart.
- **A how-to page.** `docs/how-to.md` walks through running Clodex from the DMG or from source, building it, running a node headless or in Docker, deploying to a server, Kubernetes or Fargate, and the everyday `clodexctl` commands; `cli/README.md` opens with a kubectl-users table and a glossary (node = a running engine, sandbox = a container a node hosts).
- A ticket started on a worktree role is no longer handed to another seat of that role while its own seat is still starting up.
- Direct messages no longer append a reply-format reminder on every delivery; a dm that cannot be answered is marked (no reply path) instead.
- Ticket hands can no longer poll: a third identical shell command in a row is denied by a hook with a one-line reason, and launching a subagent or a background command now tells the seat to end its turn and wait for the result.

## 5.70.0 — 2026-09-16

- The shipped team templates now pin `claude-opus-5[1m]`, so your leads, hands
  and reviewers get the 1M context window instead of whatever the CLI defaults
  to. A library template you edited yourself keeps your model; an untouched one
  picks the pin up on the next launch.
- The node API now describes itself: `GET /api/resources` lists every resource and verb a node serves (advertised as the `resources` capability in hello). Sessions gained `GET /api/sessions/<name>` and a `?workspace=` filter, and `GET /api/workspaces` lists the node's workspaces. Groundwork for the kubectl-style `clodexctl get` family.
- `clodexctl` gains kubectl-shaped reads: `get sessions|session <name>|workspaces|catalogs`, `describe session|workspace|catalogs`, `api-resources` and `version`, with `-o json|wide|name` and `-n <workspace>`. The bare `sessions` verb and the `--json` flag are removed; each prints its replacement and runs nothing.

## 5.69.0 — 2026-09-16

- clodex.sh is a real landing page now. What it served was an animated "How it
  works" explainer last touched when the product was v3.5 — no install path, no
  link to the repo, and no sign of teams, peering, `clodexctl`, headless nodes,
  plugins, wirescope or voice. The new page is the README's own tour: the
  screenshot, why a fleet needs more than a grid of terminals, one paragraph per
  subsystem, and the DMG and `clodexctl` install steps. It is static — no
  JavaScript, and nothing it loads comes from off-site. The old animated
  walkthrough is kept at `/how-it-works.html` and linked from the footer.
- Added: `scripts/tmp-sweep.sh`, a janitor for the scratch directories the test
  suite abandons in your temp folder. The suite cleans up after itself, but a run
  that is killed part way through never gets the chance, and macOS does not reap
  those leftovers on any useful timescale, so they accumulate until the sheer
  number of entries puts the filesystem under pressure. Running it bare prints what it would delete and the space it would reclaim, and
  deletes nothing; add `--yes` to actually remove. It only ever touches direct
  children of your temp folder whose names match the suite's own prefixes and are
  at least 24 hours old (`--older-than <hours>` to change that), so a suite
  running right now keeps its fixtures.

## 5.68.1 — 2026-09-15

- Fixed: ending a session now also kills whatever its CLI left running. Killing,
  archiving or destroying a seat used to signal only the session's own process,
  so a command the agent had started underneath it — a test run, a build — kept
  running with nothing left to stop it; two such runs were found an hour later
  using a core each. Quitting the app sweeps every session the same way. Each
  leftover process is targeted individually and killed outright, with no
  grace period.
- Fixed: a finished foreground Bash call no longer stays "live" in the pane. Its
  output file is deleted when the call ends, and Clodex noticed that deletion
  only through a filesystem notification the OS drops when the disk is busy —
  when it went missing the call kept its spinner and its elapsed counter for the
  rest of the session, while a call that finished a moment later finalized
  normally. The row now settles from the next refresh regardless.
- Fixed: a preserved failing-run dump is now written through a staging file
  named for the writing process, in both the shipped `clodex-run-tests` grant
  and the `test-digest.sh` one. Two runs finishing at the same moment used to
  stage through one fixed name, so the file published to
  `~/.clodex/test-failures/last.txt` could hold one run's lines spliced into
  another's while still carrying a single run's `# tree:`/`# head:` header. Each
  publish is now one run's whole output. The published names are unchanged, and
  the second run of a pair still replaces the first's dump.
- Fixed: "Clodex optimized" now turns off the built-in skills that only appear
  after a seat has run its first turn. Optimized mode used to write a snapshot
  of the skills known while the dialog was open, so every skill the CLI
  announced afterwards arrived enabled and you paid a create → first turn → edit
  skills → reload cycle to remove skills that were always going to appear. It
  now stores the denial the way a lean team template already did — "everything
  known at spawn except this keep list" — resolved when the session starts.
  This also corrects 5.68.0's skills curation: that release said both modes
  differ in every category, which was true, but the keep list named six skills
  this box has never seen the CLI offer, while the deny floor named only real
  ones. Optimized now also keeps `dataviz` and `artifact-diagramming` (charts and
  inline diagrams are ordinary repo work) and turns off `design`,
  `artifact-design` and `artifact-capabilities` (Artifact-publishing flows),
  alongside the existing review and setup skills. Standard mode is unchanged and
  still writes no skill denial, and your own saved skill defaults — including an
  explicitly empty one — still win over the shipped floor. A skill Clodex has
  never seen on this box still can't be denied before it appears. Creating
  into a sandbox or a peer box still sends that box a plain list rather than the
  deferred shape, so an older Clodex on the far side can't misread it.
- Fixed: the sidebar's web-UI arrow (↗) now works for a peer you reach by plain
  URL. It used to refuse those with "Clodex can only tunnel to a web UI over a
  transport it dials itself" — the refusal fired *because* there was no tunnel
  to open, which is exactly the case needing none. Clicking it now opens your
  browser straight at that peer's web UI, composed from the peer's own address
  and the port it advertises in its hello, and the button's tooltip shows the
  address it will open. The ssh, SSM, kubectl, GCP IAP and Azure Bastion peers
  still tunnel exactly as before. A peer that reports no web frontend is still
  refused rather than opened at a guessed port, and a peer whose web UI requires
  a token still opens no window — you get the address to open with `?token=…`,
  because a fresh tab carries no token and would land on a bare 401.

## 5.68.0 — 2026-09-15 — Optimized mode really is curated, and four fixes where Clodex showed or kept the wrong thing

- Fixed: when a ticket's verify suite failed and then re-measured green, the
  evidence of the failing run survives. The merge notice now names the tests
  that failed on the first run, not just its counts (`no names recorded` for
  older tickets stamped before the names were kept); the cold reviewer was
  already told them and the lead, who has to act on it, was not. And a green
  run now renames the previous failing run's preserved output to
  `~/.clodex/test-failures/last-red.txt` instead of deleting it, so a
  re-measure no longer destroys the only copy of the assertion text, diff and
  stack that explains why it happened. The green digest line still names no
  file, because that output describes an earlier run.

- Fixed: the `clodex-run-tests` grant every team gets now preserves a failing
  run's output to `~/.clodex/test-failures/last.txt` and names it on the digest
  line. It previously kept nothing at all — a red suite gave you one 180-char
  line of test names, and the assertion text, diff and stack behind them existed
  nowhere afterwards. Both files are fixed names — `last.txt` overwritten by the
  next failing run, `last-red.txt` by the next green one that follows a failure —
  so nothing accumulates to prune.

- Fixed: a Codex seat's transcript no longer shows the internal `[agent:from
  user]` delivery marker on the messages you send it. `clodex logs`, `clodex
  send --wait` and `clodex run` print `/api/transcript` verbatim, so every line
  you typed to a Codex seat came back prefixed with the marker and a stray
  control character; only Claude seats were cleaned. The phone page already
  stripped it in the browser, except on back-to-back sends, which merged into
  one message and left the marker on all but the first; the server-side fix covers
  those too. Peer labels like `[agent:from reviewer]` still render, as before.

- Fixed: "Clodex optimized" now really does start a new session from a curated
  subset — the core harness of read, edit, search, shell, web, subagents and
  skills — instead of nearly the whole catalog. On a fresh install the mode left
  33 of 44 tools switched on, and did nothing at all to skills, so choosing
  "Standard (CLI as-is)" made little visible difference; both modes now differ in
  every category, and the Mode hints say what each one actually gives you. The
  same defaults seed any seat spawned without an explicit roster — a headless or
  API spawn, or a team seat — so those start from the curated subset too on a
  fresh install. If you have already set your own defaults in Preferences,
  nothing changes: your explicit choice still wins, including an empty one.

- Fixed: the read-only lock on the mount path field in Preferences ▸ Phone
  access now appears only when `CLODEX_REMOTE_BASE_PATH` holds a value the app
  can actually use. A value it refuses — `"/my path"`, say, since a space is not
  legal in a mount path — is ignored and your stored prefix is what gets served.
  Until now the field still went read-only saying the box served the variable's
  value, and quietly dropped any edit you saved. In exactly those cases the
  field now stays editable and your save takes effect. The "Applies as soon as
  you save" line is also hidden while the field really is locked, where it
  contradicted the note right below it. Upgrading changes nothing about what any
  box is already serving.

## 5.67.0 — 2026-09-14 — the headless host stops dying, and comes back when an agent asks

- Fixed: a headless Clodex instance would die outright, minutes or hours in,
  with no user action involved. Seven diagnostic lines in the session engine —
  reached from background timers that fire on parked-message flushes, inject
  drains and reboot notices — called a logging method the headless host did not
  have. On the desktop app the same lines wrote a debug entry; headless they
  threw, and because the throw arrived from a timer it escaped to the crash
  handler and took the whole process with it. Operators running the headless
  host saw their instance vanish and had to lean on an unconditional restart to
  keep it alive. The headless host now logs at DEBUG like the desktop one, and
  the two hosts are held to an identical logging surface so a method can no
  longer exist on one and be missing from the other.

- Fixed: on the headless host (`node headless-main.js`, the Linux spokes and the
  Docker web image), an agent emitting `[agent:reboot]` took the box down and
  nothing brought it back. The restart now behaves as it does on the desktop app:
  it waits until every session has been idle for a while, so the seat that asked
  finishes its turn first, and if the sessions never settle the agent is told the
  restart was dropped instead of being left waiting on one. Because a headless
  restart means exiting for a supervisor to start the process again, that host
  now also refuses the intent outright when nothing will bring it back — the
  agent gets a refusal naming what is missing rather than a box that stays down,
  and the refusal costs it no cooldown, so it can say so again. Nothing to do if
  you deploy with the tools here: the shipped systemd unit and the Docker web
  image both declare themselves, so spokes and sandbox boxes keep working as
  before. If you start the headless host from a launcher of your own that
  restarts it, set `CLODEX_SUPERVISED=1` there. The restart button in the
  phone/web UI is unchanged and still restarts immediately either way.

- The phone viewer's mount path is now a field in Preferences ▸ Phone access,
  and saving it applies immediately — the wire restarts on the new prefix
  instead of waiting for the app to be relaunched. On a box started with
  `CLODEX_REMOTE_BASE_PATH` the field says so and goes read-only, rather than
  quietly accepting edits the environment variable overrides; the log line at
  startup now names the prefix actually being served.

- Fixed: if you run two Clodexes and peer them, the one on the far end of the
  link could see agents on your other machines — relayed through the instance it
  dials — but never the agents on that instance itself. It could answer a message
  the hub's agents sent it and could never start one, because it had no way to
  name them. The hub now includes its own agents in the roster it pushes, so they
  can be addressed like any other peer's, and a message to one is delivered by the
  same route their replies already came back on. This is gated by the same
  per-peer "relay allowed" mark that already governs the rest of that roster: a
  peer you have not marked still receives nothing, and there is no new switch to
  set. Bash sessions stay private and are never listed.

- Fixed: the peers list you get back from `[agent:who]` showed those hub-side
  agents with a `(via <hub>)` suffix,
  which reads as "reachable only by passing through a third machine". They are
  not — the hub is the box you are peered with directly. They now list bare, and
  the suffix is kept for what it was for: an agent on some other machine that a
  hub relays for.

- A file under `docs/notes/` may now be as long as the facts it records require.
  The old 40-line ceiling had become the binding constraint: of 51 note files,
  ten sat at exactly 40 lines and six more at 38-39, so notes were being trimmed
  to fit rather than written to length — and at least once a fact was discarded
  outright because there was no room for it. The ceiling is now 120 lines, which
  still catches a runaway essay but stops rationing the one channel meant for
  facts the code cannot express. Nothing else moves: source files are held to the
  same no-new-comments rule as before, every `##` heading in a note must still
  name a real symbol in the file it describes, and a single fact is still one or
  two lines under that heading.

## 5.66.0 — 2026-09-14 — a rework goes straight back to work, and the browser menus stop drifting

- The browser GUI's menus are now held to the desktop's by a test, so the two cannot quietly drift apart again. It checks what has to match — the order of the Window menu's Peers and Sandboxes sections, and that the "Manage Peered Clodexes…" and "Manage Clodex Sandboxes…" entries are always offered — and deliberately leaves alone the places the two legitimately differ, such as the desktop-only "Open Log File" and "Check for Updates…".
- A ticket review that comes back REWORK now goes straight to the seat holding
  the branch, instead of stopping at the team lead. The lead gets a short brief
  listing the must-fix titles, which seat received the rework, and that no
  action is owed — rather than a multi-KB verdict it had to read and re-send by
  hand. With no live seat nothing changes: the lead is told the rework was not
  dispatched and is owed. `[agent:task respec <id>]` still reaches the seat if
  the lead wants to correct a verdict mid-rework.

- The browser GUI's menus now match the desktop's. Sandboxes has left the File menu and lives under Window, listing your running boxes the way Peers already were, with "Manage Clodex Sandboxes…" always there even when no box has been started. Plugins now has one route instead of two: the File ▸ Plugins… entry shows only when the top-level Plugins menu is absent, which is the fresh-install case it exists for.

- A headless Clodex running on your own machine can now manage sandboxes from its web GUI — the Sandboxes dialog used to answer "Couldn't check Docker — sandbox manager unavailable" on every headless instance, before it ever looked for Docker. One running *inside* a sandbox box still cannot, which is what the flag was always meant to say: the question is whether there is a Docker to reach, not whether there is a desktop window. Note that this puts sandbox start/stop/rebuild within reach of anyone holding the instance's web token, since the browser is a headless instance's only frontend.

- **Breaking:** the phone viewer no longer answers under `/c` unless you ask it to. The mount prefix used to default to `/c`, which meant every Clodex served its entire API twice — once at `/api/*` and again at `/c/api/*` — so an ingress path match, a WAF rule or an audit filter written against `/api/*` was silently bypassable through the alias, and nothing declared it existed. Unset now means no prefix: `/` and `/api/sessions` serve exactly as before, `/c/` 404s. To restore the old route, set `CLODEX_REMOTE_BASE_PATH=/c` or the new `remoteBasePath` setting. That setting is the other half of this change — the prefix is now persisted rather than env-only, so a packaged `.app` launched from Finder (which inherits no shell environment) can set it at all. The variable still wins over the stored value and is never written back, so a launch without it returns to whatever Settings holds.

## 5.65.0 — 2026-09-13

- The phone viewer can be mounted under any path: `CLODEX_REMOTE_BASE_PATH=/i` serves it at `example.com/i/` so a second instance on the same box no longer needs an nginx rewrite to borrow the first one's `/c`. The default is unchanged — leave the variable unset and `/c` works exactly as before, as does the unprefixed root. A value that is not a plain path (`..`, a backslash, an empty segment) is logged and ignored rather than mounted somewhere adjacent.
- The two-instances recipe now covers moving an existing team into the second instance — its session rows, memory and tickets, with no downtime — and says which of the two frontends `CLODEX_WEB_PORT` actually turns on, so a launcher that omits it no longer sends you to the phone viewer thinking it is the GUI.
- A second Clodex on the same box is now configured entirely from the shell: `CLODEX_REMOTE_PORT` and `CLODEX_WIRESCOPE_PORT` move the peer wire and wirescope off the ports the first instance holds, so the two-instances recipe is a copy-pasteable pair of shells instead of a procedure that stops to have you open Settings on the instance that has no window yet. Either var wins over the port stored in that instance's settings and is never written back, so a launch without it returns to whatever Settings holds; an unparseable or out-of-range value is logged and ignored rather than bound.

## 5.64.16 — 2026-09-13 — one intent to dispatch, a popover that reads as a form, and prose where you look for it

- The team roles popover reads as a form again. A role's pickers (prompt, account, template) are as wide as the names they hold instead of spanning the whole popover to show the word `hand`; the popover is the only thing that scrolls, so an expanded role no longer opens a second scrollbar inside the first and no longer cuts `cwd` off mid-label at a fold; the dispatch picker has the caption every field beside it already had; and the editor no longer repeats the role's name or shouts "EDIT THIS ROLE" at you for clicking it open. The selected dispatch option now wears the same highlight the rest of the app uses for a selected thing, rather than the red reserved for primary and destructive actions.
- When you type to a seat, its reply now leads with the intents it fired and closes with the prose for you, so the part you read sits at the end of the turn instead of buried above a ticket spec it unrolled. The seat is also told that this ordering makes a forgotten `[agent:end]` costly — the unclosed body would swallow the text meant for you — and the greedy-body rule no longer offers the older "above the intents" placement as an equal option.
- A team lead can file and dispatch a ticket in one intent: `[agent:task add hand start] <spec>` writes the ticket and starts it, and answers with a single line naming the new ticket id, the seat and its branch. The two-step is unchanged — `add` on its own still files work held for later, which is how you queue a ticket behind a hand already in the same files — but the lead no longer has to spend a turn learning the id before it can start the work, which is how it came to guess ids. `park` and `start` mean opposite things and are refused together rather than one being silently picked.

## 5.64.15 — 2026-09-13 — a team owns its reviewer, and a seat knows you from a machine

- A team created from now on owns its reviewer's template: the create writes `teams/<team>/templates/reviewer.json` from the shipped copy and points the reviewer role at it, the way it already did for the lead and the hand. Editing that file — the `--model` in particular — changes the reviewer for that team alone, instead of every team sharing one library file. Teams created before this keep resolving the library copy exactly as they did.
- Every agent seat now knows the difference between you and a machine: input you typed gets a turn that ends in prose you read, while a peer dm, a reminder or a ticket gets the intents it calls for and no closing summary addressed to nobody. Nothing you are waiting for goes quiet — a result you asked for still comes back in a line even though it arrives as machine input, a dm still gets its reply, a ticket its full report, and anything only you can decide still reaches your inbox.
- `[agent:team role-add|role-set <role> model:opus|sonnet|fable]` now derives the 1M-context variant of that model, so a hand or custom role asks for Opus and gets the 1M Opus rather than the 200k one. `haiku` is unchanged, in this kv the alias is still the only way to name a 1M id (the intent's argument list ends at the first `]`, so a bracketed id cannot be typed into the kv), and templates already derived keep their literal `--model` until the role is re-derived. A standing seat on a derived 1M model is still asked to compact at the same absolute-token thresholds (175k), which are priced on payload cost, not window size.

## 5.64.14 — 2026-09-13 — three things an operator touches: the reviewer's model, the browser menus, and messages from the phone

- A built-in role's template is editable from the team popover: the `lead` and `reviewer` rows now name the template their seats boot on and open it in the template editor, so changing which model the reviewer runs no longer means finding and hand-editing the right JSON file.
- The browser menubar's two-level submenus work with the mouse: opening a deeper panel no longer destroys the one the pointer is in, so Library ▸ Prompts ▸ New Prompt… and ▸ Manage Prompts… can be clicked again, and a submenu that would overflow the window flips to the other side of its parent instead of opening detached at the screen edge.
- A message sent from the Clodex app's own page arrives as operator input with no reply address, so a seat answers in its normal output instead of messaging a human who cannot receive it.

## 5.64.13 — 2026-09-13 — a mid-turn dm can be superseded, and the supersede is never silent

- A dm that is parked because the target was mid-turn keeps its content key, so an urgent re-send of the same message supersedes it instead of arriving twice.
- An urgent dm that supersedes a parked copy now says so even when that copy carried no resend id, so the mid-turn case reports one delivery instead of logging two identical sends.

## 5.64.12 — 2026-09-13 — a superseded dm is visible, and a diverted re-park stays supersedable

- A dm that is released or delivered urgent and then parked again because a draft was open keeps its content key, so a later urgent re-send of the same message still supersedes it instead of delivering twice.
- When an urgent dm claims the parked copy of the same message, the sender is told which park id was consumed and the IPC log records the send as `URGENT (supersedes <id>)`, so a superseded delivery is visible instead of looking like two sends.

## 5.64.11 — 2026-09-13 — three sentences readers act on now say the true thing

- The run-tests digest names the exact `TOTALS:` line it could not find instead of "no TOTALS summary"; the lead prompt says how a project's artifact-dir hash is derived; the plugin API doc's `removeWorktree` row states the `deleteBranch` option and its return fields.

## 5.64.10 — 2026-09-13 — a hand can measure its comment delta over test files too

- `scripts/comment-delta.js` reports comment lines added against the merge-base across every changed `.js` file, test trees included, using the ratchet's own tokenizer; the hand prompt names it as the pre-report check, since the ratchet's green says nothing about `test/`.

## 5.64.9 — 2026-09-13 — an urgent re-send of a parked dm arrives once

- Re-sending a dm as `urgent` after it was parked for a cold peer no longer delivers it twice: the urgent copy claims the parked copy of the same message (same sender, same body) for that target before it is injected, so the peer reads it once.

## 5.64.8 — 2026-09-13 — a refused create leaves no minted branch behind

- A refused New Session create now also deletes the branch the dialog minted for its opt-in worktree (never a pre-existing branch the operator named), so nothing is left behind; a branch git refuses to delete is kept and named in the toast.

## 5.64.7 — 2026-09-13 — reserved roles always join, and a refused create rolls its worktree back

- `team:join` spawns a standing seat for `lead` and `reviewer` even when the role's `dispatch` on disk says spawn or worktree, matching how the ticket loop routes work to those roles; only non-reserved per-ticket roles are refused.
- The New Session dialog removes the opt-in worktree it just created when the spawn is refused (a per-ticket role on Join team, a bad name, a broken install), instead of leaving an orphaned checkout on disk (a branch the dialog minted still remains); a failed removal names the path in a toast.

## 5.64.6 — 2026-09-13 — a stopped box's version is marked last seen

- `[agent:team sandbox status]` says "last seen" beside the version when the box's wire is offline, instead of presenting a stopped box's last-known version as current.

## 5.64.5 — 2026-09-13 — a box says which Clodex it runs, and its origin markers cannot be shadowed

- Peer wire: the origin marker a box keeps for a peer that dm'd it uses a name no peer label can take, so a label ending in `.origin` can no longer shadow or erase another origin's marker.
- `[agent:team sandbox status]` names the Clodex version the box reports on its wire, so a lead can tell whether a rebuild picked up a release without asking a seat inside.

## 5.64.4 — 2026-09-13 — a kv-only role verb keeps its hands off the brief, and a box can always reply to the desktop

- `[agent:team role-set …]` / `role-add …` with only key:value flags and nothing after the bracket no longer swallows the lines that follow as the role's brief; a brief on such a line starts on the head line.
- The IPC prompt's greedy-body rule names the exception introduced for kv-only `team role-add`/`role-set`; a `team sandbox` verb emitted inside a sandbox box says to run it from the desktop.
- Peer wire: a box remembers every peer origin that has dm'd it (a marker beside that origin's outbox dir), so a seat inside a sandboxed team can still reply to the desktop after the box restarts or the outbox drains, and the reply trailer no longer calls that address unreachable.

## 5.64.3 — 2026-09-13 — the roles popover and Join team tell the truth about a per-ticket role

- Team popover: the offer card for a stock role the team lacks shows that role's real dispatch (the stock hand runs per ticket in its own worktree), instead of a fixed "standing".
- Join team as `hand` (or any role that runs per ticket) no longer spawns a standing seat the ticket loop would never deliver to; the reply says the role runs per ticket and how to dispatch to it.

## 5.64.2 — 2026-09-13 — a fresh team reviews its own tickets, and a sandboxed team can be deleted

- `task done` on a ticket that records no branch now says it closed WITHOUT review, instead of a plain "closed (done)" that reads as if the cold reviewer ran.
- A team created from the Create Team dialog gets a hand role dispatched per ticket into its own worktree, so `task start` mints a seat and every `task done` reaches the cold reviewer; the default kit's lead and hand seats no longer boot with every host skill and, for the hand, every tool.
- The team lead and hand prompts state the exact suite-summary line the merge gate reads (`TOTALS: <n> pass, <n> fail, <n> tests`, stdout, last match), and a runner that prints anything else escalates with a message naming that shape instead of "no TOTALS summary" while quoting one.
- Delete Team… on a sandboxed team also stops and removes its box, its state under `~/.clodex/boxes/team-<name>/` and its peer entry, so a throwaway sandboxed team leaves nothing behind; a box that cannot be reached blocks the delete instead of orphaning it.

## 5.64.1 — 2026-09-12 — first fixes from a sandboxed team's feedback

- The sandbox image now ships `clodex-run-tests.js`, so the `clodex-run-tests` exec grant works inside a box instead of failing with a module-not-found that the one-line stderr tail hid as `Node.js v22`.
- Inside a sandbox box `[agent:memory remember]` works: the host library is mounted read-only per catalogue directory, so the box's agent memory dirs stay on its own writable state volume instead of under the read-only mount.
- The sandbox image trusts every git repo inside the box, so a box seat no longer hits the dubious-ownership refusal on the mounted project folder or on the ticket worktrees beside it.

## 5.64.0 — 2026-09-12 — a team can be created straight into its own sandbox box

- (internal) the box-side half of `team sandbox up` is a method the desktop can call without an intent, in preparation for teams created straight into a box.
- A team manifest can carry `sandboxed: true`: the desktop then holds only a pointer to a team that runs inside its own sandbox box, and no desktop seat in that folder is treated as a member.
- Create Team has a "Run this team in a sandbox box" checkbox: the folder and a pointer manifest are created on the desktop, the box `team-<name>` is built from the released image with that folder mounted as its work dir, the team is shipped in and its lead boots inside — so the team keeps working while the desktop reboots. The Teams menu lists it as "<name> — sandboxed" and opens the box's web UI.

## 5.63.15 — 2026-09-12 — the Account picker is a Claude-only control

- New Session and Edit Session no longer offer the Account picker on a Codex seat — it selects a Claude credential store, which Codex does not read.

## 5.63.14 — 2026-09-12 — Delete Session… clears a row whose seat already died

- Delete Session… on a row whose seat already died (e.g. a resume that exited during launch) removes the row immediately instead of leaving a ghost until the next relaunch.

## 5.63.13 — 2026-09-12 — a file viewer an agent pushes names the seat that pushed it

- A file viewer an agent pushes onto the operator's screen with `[agent:file view]` now says which seat pushed it ("pushed by <name>", or "pushed by <name>@<peer>" for a box or peer seat) next to the path in its title bar; a viewer the operator opens themselves carries no label.

## 5.63.12 — 2026-09-12 — Edit Session gets its Skills section; the tab bar stops wrapping; the phone transcript cursor survives a mid-turn re-merge and drops harness blocks

- The Edit Session dialog now shows its Skills section for a local seat too (it was peer-only), and saving it writes both the disabled-skills and injected-skills lists — the same section the new-seat dialog and the default preferences already have.
- The bottom-panel tab bar no longer wraps "IPC Traffic" or crushes a tab's count badge into its Clear button when the quota chip is long: the tabs, badges and action buttons keep their width and the chip is what shortens (its full text stays in the tooltip).
- `GET /api/transcript/:name`'s `cursor` is now the start of the last turn (the earliest message that can still change) rather than the last message returned, and the response without `since` carries it too: a reply that re-merges mid-turn shortens the list, and a client polling from the old tail got an empty page and, on the phone page, a blank view. The phone page no longer blanks on an empty page.
- The transcript API and the phone page no longer show a subagent's `<task-notification>` block (task ids, output paths, the whole result body) as a conversation message; it is dropped like the harness's `<system-reminder>` blocks already are, so it no longer splits the reply it interrupted into two bubbles either.

## 5.63.11 — 2026-09-12 — the phone transcript gains a cursor; a second-account seat registers its login with the proxy

- `GET /api/transcript/:name?since=<seq>` returns only the messages from that ordinal on (inclusive, so a growing reply is replaced rather than duplicated); each message now carries `seq`, the response carries `cursor` and `complete`, the peer hello announces `transcript-since`, the host caches the parsed transcript by file size and mtime so an idle poll no longer re-parses the JSONL, and the phone page uses the cursor.
- A seat spawned on a non-default account (`CLAUDE_CONFIG_DIR`) now registers that credential store with the proxy at spawn (`POST /_accounts`, only when the proxy announces `capabilities.accounts`), so the proxy refreshes that account's OAuth token on its own and an idle keep-warm seat on a second subscription no longer lapses after ~8 hours.

## 5.63.10 — 2026-09-12 — the keep-warm ping uses the seat's own login; wirescope v0.6.67

- The keep-warm ping now re-reads the OAuth bearer from the SEAT's own credential store (its `CLAUDE_CONFIG_DIR`'s `.credentials.json`, or the Keychain item the CLI derives from that dir) instead of the default account's, so a seat on a second subscription no longer pings as the first one — which had been every ping a 429 on the wrong quota while the hold showed armed.
- wirescope is vendored at v0.6.67: the proxy keeps one credential store per `CLAUDE_CONFIG_DIR` (`POST /_accounts?config_dir=`), refreshes each account's OAuth token on its own schedule, and reports the account a session's requests carry in `/_status`. Clodex does not register accounts with it yet; that lands next.

## 5.63.9 — 2026-09-12 — a team box borrows a Claude login

- `[agent:team sandbox up|rebuild]` seeds the team box's Claude login from a box that already has one (`shared` first, then the legacy `sandbox`, then any other), so a team lead no longer boots "Not logged in"; the reply says which box it borrowed from, or says `NO CLAUDE TOKEN` and how to paste one. A token pasted for the box in Settings ▸ Sandboxes still wins — a box that has one is left alone.

## 5.63.8 — 2026-09-12 — a torn-down team box stops being dialled

- `[agent:team sandbox down]` now also removes the box's `team-<name>` peer entry from settings, so a torn-down box stops being dialled; a `down` that fails leaves the entry in place.

## 5.63.7 — 2026-09-12 — a box seat's note really lands, and its dm names a typeable origin

- The `inbox: 'claim'` mark a sandbox writes on its box's peer entry now survives the settings sanitizer, so a box seat's `[agent:notify-user]` really reaches the desktop inbox — before this the mark was stripped on save and the 5.63.5 forwarding never ran.
- A dm claimed from a sandbox box is now tagged `<seat>@<origin>` using the same label-or-host-or-id rule as `[agent:who]`, so the reply hint names an address the receiver can actually type (`lead@team-<name>`), instead of the box's display label with its space.

## 5.63.6 — 2026-09-12 — a box survives spawning its first seat

- A sandbox box mounts its per-agent runtime dir (`~/.clodex/run`) as a tmpfs instead of leaving it on the host-bound state dir, so spawning a seat inside the box no longer dies on the `chmod` of its socket (Docker Desktop's file sharing refuses `chmod` on a socket inode, which crashed the box and left `team sandbox up` reporting `fetch failed`).

## 5.63.5 — 2026-09-12 — a box seat's notify-user reaches the desktop inbox

- A peer reply larger than the 1MB response guard now reports `response too large` to the caller instead of silently dropping the callback, so a dm or inbox claim against an oversize page fails loudly and the next claim still runs.

- A `[agent:notify-user]` raised by a seat inside a sandbox box now lands in the desktop operator's inbox as `<seat>@<box origin>` (toast and inbox badge included): the desktop claims the box's notes over the wire the way it claims box dms, and removes them from the box. Only peer entries the sandbox marks `inbox: 'claim'` are drained — a laptop peer's inbox stays its own operator's.

## 5.63.4 — 2026-09-12 — the box boots its team's lead, and a dm reaches a box seat by its id

- `[agent:team sandbox up]` boots the team's lead inside the box (posted as `{ name, team }`, so the box spawns it from the manifest shipped into it) in place of the old `worker` fixture, reports `lead <name> seeded|present|NOT seeded: …` — with a rebuild hint when the box image predates the team arm — and a failed team copy no longer skips writing sandbox.json.
- A `name@origin` dm address now resolves against a peer's configured label, its id, or the host label it announced when it connected — in that order, through one resolver — so a sandbox box's seats can be reached as `<seat>@team-<name>`, which is also how they answer; `[agent:who]` lists such peers under that suffix instead of dropping them because their display label has a space.

## 5.63.3 — 2026-09-12 — a wire caller can spawn a team lead from the host's own manifest

- `POST /api/sessions` accepts `{ name, team }`: the receiving host spawns that team's lead from its OWN manifest — template, prompts, exec grants and intents all come from the host's disk, nothing else in the body is read, and any name other than the manifest's lead is refused — which is how a sandbox box will boot the team shipped into it.

## 5.63.2 — 2026-09-12 — the hand prompt bounds what a hand reads; a box keeps its state on the host and receives its team

- The hand prompt gains a "Tool results" section that bounds what a hand reads into its own context (head/sed ranges, stat before diff, no cat over 200 lines, Explore agents for large files, no polling while waiting), the neighbour-comment check drops from 25 lines of context to 5, and the shipped copies catch up with the report shape, worktree rule and no-operator posture the clodex team's own copy has carried for a week.
- `[agent:team sandbox up]` ships the team into the box: its prompts, templates, exec grants and a `team.json` rewritten to the box's work dir with every `account:` dropped land in the box's own teams dir (under `~/.clodex/boxes/<id>/dot/teams/`), once — a box that already carries the team keeps its own copy — and `sandbox.json` records where.
- A sandbox box keeps its state (`/data`, its `~/.clodex` and its `~/.claude`) on host directories under `~/.clodex/boxes/<id>/` instead of docker named volumes, so a killed or rebuilt container loses no seat, ticket or login and the operator can back the box up or resume its seats; deleting the box deletes that folder and nothing else. Existing boxes start with empty state on their next `up` (the login rides auth.env); the old `clodex-data`/`clodex-dot`/`claude-auth` volumes stay until `docker volume rm`.

## 5.63.1 — 2026-09-11 — a seat can ask what its exec runs are doing; the role account is a picker

- `[agent:exec status] {}` tells a seat what its exec runs are doing — running with elapsed time, or finished with the result line — without a grant and without spawning anything, and the seat-facing exec prose now says a long run reports on its own instead of claiming success is silent.
- The role Account field in the team popover is a picker of the registered account labels (with "default" first) instead of a free-text box that only accepted those labels anyway, and a collapsed role row shows its account beside the dispatch chip.

## 5.63.0 — 2026-09-11 — roles carry an account; rework seats replaced past the compact threshold; execs report their runs

- A granted exec run longer than a minute acknowledges its start with the run number and ceiling, injects a "still running" line every few minutes (`statusEveryMs`, default 3m), and stamps the result with the same run number, so a seat never has to poll to learn whether its suite is alive.
- **Teams:** a role can name an `account:` label (`team role-add`/`role-set`),
  and every seat the loop mints for it — ticket hands, cold reviewers, one-shot
  spawns — boots on that account's config dir. Ephemeral seats could not be moved
  to a second subscription before: they live too briefly for Edit Session, and
  reviewer template env drops `CLAUDE_CONFIG_DIR` by design. `account` is the one
  field the built-in `reviewer` role accepts from `role-set` and from its row in
  the roles popover — every other key on it is still operator-owned — and the
  label is checked against the registry at every door that sets it.
- The hand prompt tells a ticket hand to add no comment lines at all and to
  check only the comments its own hunks touch, instead of commenting and
  trimming back to net zero and sweeping the whole file; two hands in a row
  burned their last 100k tokens on that trim.
- A rework is never handed to a ticket seat whose context is past the compact
  threshold (default 175k tokens): the loop archives that seat, spawns a fresh one
  onto the same branch and worktree, delivers the must-fixes there, and the reject
  reply names the replacement.
- A suite-lock refusal now says how long the running suite has left, hands the
  caller the exact `[agent:remind in <K>m]` line to emit, and tells it to end
  its turn; the digest line carries the run's wall time. A refused hand used to
  retry every minute or two against a 5-minute suite, re-billing its whole
  context each time.

## 5.62.2 — 2026-09-11 — loop closes out green merges; Edit Session keeps team prompts

- Edit Session lists the seat's team-own append prompts (the team brief among
  them) and keeps any append stem it could not draw, so saving the dialog — an
  account change, a tool toggle — no longer silently strips the team brief from
  a lead's record.
- A ticket whose merge came back green is closed out by the loop itself (seat
  retired, worktree removed, branch deleted) and the MERGED notice reports that
  final state in one message; `task accept` is only owed where the loop could
  not close out, and is a no-op on a ticket it already did. Verdict notices no
  longer end with a step or a reply address for a reviewer seat that is already
  gone.

## 5.62.1 — 2026-09-11 — teams protocol: role binding by name, duplicate-intent echo, exec-grant honesty, locked-down sandbox worker

- The roster's "[agent:exec clodex-team]" line is printed only to a seat that
  actually holds the grant; a seat without it is told how to get it, and
  spawning a team's lead on a template that carries no clodex-team grant warns
  in the spawn reply.
- A ticket/remind/spawn/team intent swallowed as a duplicate of one earlier in
  the same reply is echoed back as "skipped: duplicate …" instead of vanishing
  into the log; the lead prompt now says acks are per-intent and asynchronous,
  so a missing ack is not a dropped verb (gathered teams: re-gather to pick up
  the prompt change).
- A seat spawned into a team's root under a name that binds to no role is told
  so in the spawn reply, with the name that would bind; an undelivered ticket
  dispatch names that spawn line too.
- **The sandbox worker is a fixture, not a full agent**: the `worker` seat that
  `team sandbox up|rebuild` seeds runs without Bash, file-editing, web or
  subagent tools and with a fixture prompt, so it can answer intent probes but
  cannot change the box's repo.

## 5.62.0 — 2026-09-11 — Move-by-model sees every Fable seat, moved seats keep their folder trust, and the loop says what the lead owes

- **Moved seats stop asking to trust their folder**: a minted account copies the
  default account's folder-trust answers, and Re-sync / Move refresh them, so a
  seat restarted on another subscription opens its workspace without the trust
  prompt. **Log in** now opens its shell in the account's own config dir.
- **Sandbox worker seed no longer depends on an env token**: `team sandbox
  up|rebuild` always tries to seed the `worker` seat and reports the box's own
  error if it fails, so a box logged in through the claude-auth volume gets its
  worker too.
- **Move-by-model sees the settings default**: a seat that runs a model through
  `settings.json` rather than a `--model` flag is now selected by "Move seats on
  model", and the model list offers that default.
- **The ticket loop says what the lead owes**: a reviewer ACCEPT and the MERGED notice both name the `task accept` step, and a merged ticket left unaccepted for ten minutes gets one reminder.

## 5.61.1 — 2026-09-11 — The Accounts pane fits the dialog, and ticket hands cannot stage the whole tree

- **Preferences ▸ Accounts fits the dialog**: the add form, config-dir field and
  "Move seats on model" row lay out on their own lines with the dialog's dark
  controls, instead of one select swallowing the row.
- **Ticket hands cannot stage the whole tree**: a generated hook denies `git add -A`/`--all`/`.`/`-u` and `git commit -a` on a ticket seat, with a reason telling the hand to add the paths it edited; every other seat is unaffected.

## 5.61.0 — 2026-09-11 — Registered subscriptions: accounts, a select on every seat, and a quota chip per account

- **Registered subscriptions**: Clodex keeps a list of Claude accounts
  (`~/.clodex/accounts.json`), mints an isolated config dir per account that
  shares transcripts, plugins and skills with `~/.claude`, labels every session
  row with its account, and can move every seat on a given model to another
  account in one step.
- **Accounts in the UI**: Preferences ▸ Accounts lists your registered Claude
  subscriptions with Add, Log in (opens a shell on that account for `/login`),
  Re-sync and Remove, and "Move seats on model X here"; the new-session and edit
  dialogs gain an Account select, and a session row shows its account when it is
  not the default.
- **One quota chip per account**: with more than one registered subscription in
  use, the drawer shows each account's plan quota as its own labelled chip,
  keyed by the seat's account rather than by whichever org header arrived last.

## 5.60.0 — 2026-09-11 — Team sandboxes: a box per team, built from any ref, ready with seeded seats

- **Team templates keep their brief when edited**: the template editor now lists the owning team's own append prompts (e.g. `team-project`) as a checked section, so saving a team template no longer silently empties `appendPromptFiles`.
- **A managed sandbox can track a git ref**: set "Track git ref" on the box to
  `master` or a ticket branch and Rebuild builds the box from that commit, so a
  team can run merged work beside the desktop app without restarting it.
- **A team can bind its own sandbox**: `[agent:team sandbox [up|rebuild|down|status] [ref:<ref>]]`
  builds box `team-<name>` from that ref and writes the team's URLs and token to
  `~/.clodex/teams/<name>/sandbox.json` (0600), so a team tests merged code on a
  box while the desktop keeps running. Only `up`/`rebuild` reconfigure the box
  (a box with no ref yet starts on `master`); a later `status` or `down` leaves
  the tracked ref alone.
- **A team box comes up ready**: `[agent:team sandbox up|rebuild]` now waits for
  the box's health check, seeds a `bash` shell and a Claude `worker` (when the
  box has a Claude token), and replies only when the team can send to it.

## 5.59.0 — 2026-09-11 — Cost on every ticket, the Inbox on the phone, and honest standing-seat attribution

- **Phone access serves the operator Inbox**: list, mark read, read-all and
  remove over `/api/inbox`, an `inbox` event on the SSE stream so a phone and
  the desktop keep the same unread badge, and an `inbox` capability in hello so
  older apps hide the tab.
- **Every ticket shows what it cost.** A done ticket on the tickets board carries
  its hand figure plus its review rounds, one in progress carries a live figure,
  and the board header carries the team's total. A ticket whose spend could not
  be attributed to a seat says `cost unknown` rather than `$0` — it burned real
  money and a zero would read as free work. Standing seats, which have no ticket
  end to book against, now record their spend at session end, `/clear` and
  compact into `~/.clodex/teams/<team>/cost.jsonl`; `[agent:exec clodex-team]
  {"action":"cost"}` reads the whole ledger back, and `target:<ticketId>` reads
  one ticket's split.
- **A ticket's cost record no longer claims a long-lived seat's whole spend was
  that one ticket's.** The rollup sums the ledger of the seat that worked the
  ticket, which is the ticket's cost only when the ticket loop minted that seat
  and tore it down at the close. A seat that outlives the ticket — a standing
  hand you dispatch to by name, working ticket after ticket — had its entire
  lifetime billed to whichever ticket it happened to close, and the record
  labelled that number exact. One such row read $594.98 against 29 minutes of
  work. Those rows are now marked `seat-lifetime`, which says the number is an
  upper bound on the ticket rather than a measurement of it, and they are kept
  distinct from the rows whose seat could not be identified at all, so the two
  can never be added together or quoted as one figure. Ticket seats the loop
  mints are unaffected and still report exact. Applies to tickets closed from
  here on; existing records are not recomputed.

## 5.58.0 — 2026-09-10 — Team kits, interim text on the phone, and the auto-mode classifier as a side call

- Team create takes `kit:<name>`: `default` builds the team on your own Claude
  Code setup (plan mode, skills, agents and tools left as you have them);
  `clodex` is the aggressive ticket-loop profile the stock templates used to
  impose on every team. Kits live in `~/.clodex/library/kits/` and mirror a team
  directory; an unknown name lists what is available and creates nothing.

- `[agent:team create kit:?]` lists the kits without needing a team name, and the briefed-create reply names the template the lead really booted on rather than always saying `clodex-team-lead`.

- The wire proxy recognises Claude Code's auto-mode permission classifier as a side call — on an auto-mode seat it was a third of all requests. A seat's turn count and its activity clock no longer move for the classifier's calls, so an idle seat reads idle. Its cost still lands on that seat, as every side call's does.

- wirescope vendored at v0.6.66: the auto-mode permission classifier gets its own cost bucket and no longer poses as the seat's last replayable request.

- Phone view: the model's interim text — what it writes between tool calls inside one turn — now appears as small dimmed notes as the turn progresses, so a long turn no longer looks frozen until its final reply lands.

## 5.57.0 — 2026-09-10 — The stale-host note stays on the Clodex team, and team create's replies keep up with mode:interview

- Library > Prompts: a long team prompt name keeps its system/append suffix, and an empty library kind says "(no library system prompts)" so a plugin's rows beneath it do not read as a contradiction.
- Small fixes: the Manage Plugins refresh never leaves an unhandled rejection, the inbox page size treats a missing or infinite limit as the default 30, and boundary-check prints its usage instead of a stack trace when run without a file.
- Team create's replies keep up with it: a failed brief save suggests a retry that keeps mode:interview, a failed lead spawn says which arm to tell the lead it is in, and the create help line no longer sends a briefed team through spawn, gather and role-add.
- The "running host booted from OLDER code" note rides only the Clodex team's own ticket replies: a lead on another project never sees a warning it cannot act on.

## 5.56.0 — 2026-09-10 — The Inbox pages its notes, and Manage Plugins re-checks the library when it opens

- The Inbox drawer loads the newest 30 notes and offers a "Load older" row for the rest, instead of rendering every note ever raised on each open.
- Manage Plugins re-checks the plugin library when it opens, so a plugin pushed after the boot-time check shows its "Update available" note within seconds instead of waiting for the six-hourly sweep.

## 5.55.0 — 2026-09-10 — Team create gains mode:interview: the lead interviews the operator before its first ticket

- `[agent:team create]` takes `mode:interview`: the team is set up from a few words, and the lead's first turn interviews the operator and rewrites the brief itself before filing a ticket, instead of treating the words as a finished spec. Omitted or `mode:kickstart` is today's behaviour.

## 5.54.0 — 2026-09-10 — Library > Prompts is three submenus: System, Append and Teams

- Library > Prompts is now three submenus, System, Append and Teams, each opening its own list, so team prompts no longer sit beside the Append header looking like one more kind.

## 5.53.0 — 2026-09-10 — The Library menus share one layout: library, teams and plugins under their own headers, folding into submenus when long

- The Library menus share one layout: library entries first, then each team and each plugin under its own header (prompts split System / Append), and when a list runs past sixteen entries every group folds into its own submenu. Team-owned templates and prompts are now reachable from the menu and open in the editor as the team's copy.

## 5.52.0 — 2026-09-10 — Teams own their templates and prompts: copied per role at create, listed and editable per team, picked from the popover

- A new team gets its own copy of each role's template: create and role-add copy the stock template to `templates/<role>.json` in the team's directory and point the role at it, so what you edit for a team is the team's own file, not the library's. Existing teams are untouched (use `[agent:team role-set <role> model:<alias>]` to derive a copy).
- Same for prompts: create and role-add copy each role's stock system prompt to `prompts/system/<role>.md` in the team's directory and point the role at it. The copy is the team's fork; delete it from the Prompts drawer's Team group to fall back to the library's current version.
- A team's own prompts now show up everywhere its templates already did: the Prompts drawer lists them under "Team <name>" (with a "Shadowed by team" note on the library copy), Edit saves into the team's directory, and the role prompt picker in the team popover offers them under a Team group instead of flagging them missing.
- The team popover's template field is now a picker: a role's own template (Team group), the library's, and plugin templates, with an Open button that jumps into the template editor. Changing a team's hand model is: open the team popover, Open the hand's template, set the model, save.
- Stock team templates (`clodex-team-lead`, `clodex-team-hand`) no longer pin `--model claude-opus-5` and no longer keep the ListAgents tool: a new team seat runs the box's default model with eight tools. `[agent:team role-set <role> model:<alias>]` still derives a pinned team-local copy when a team wants a specific model.

## 5.51.0 — 2026-09-10 — The team popover says what is happening: per-ticket seats, the reviewer loop, and the tickets board

- **Teams:** the roles popover gains a Tickets section: the open board (seat, step, since when) and the last five landings (merged, merge failed or cancelled, with the review round count), refreshed with the popover. Before, the board was visible only as the text reply to [agent:task list].
- **Teams:** the roles popover now says what each role is doing. A per-ticket role shows the seat a ticket minted and which ticket it is on, or the open tickets waiting, or the last ticket that landed and when; the reviewer row says it is spawned per review round and shows the round in flight or the last verdict; the header explains standing versus per-ticket roles. Before, a per-ticket role read "no seat in this window" while its hand was mid-ticket, and the reviewer showed a dispatch mode it never reads.
- **Teams:** a read-only `team:activity` channel reports, per role, the seats a ticket minted and which ticket each is on, the open tickets, the last one that landed and how, and for the reviewer the review rounds in flight and the last verdict. Groundwork for the roles popover; nothing visible changes yet.

## 5.50.0 — 2026-09-09 — Delete Team… from the Teams menu, and a rotated-away conversation is no longer kept warm

- **Keep-warm:** a perpetual hold is restored at startup only for a seat's current conversation. Before, an id left in a seat's /clear history kept re-arming after a rotation, so a dead conversation was pinged hourly at full context price on every launch; such a record is now dropped and the file rewritten without it.
- **Teams:** the Teams menu gains Delete Team…, listing every team, including one whose manifest no longer loads. The confirm says what goes (the team's directory under ~/.clodex/teams: manifest, prompts, templates) and what stays (the project, its ticket history and task artifacts, every seat's session record). A team with a live seat or an open ticket is refused with both listed. Before, the only way to remove a team was to delete its directory by hand.

## 5.49.0 — 2026-09-09 — One intent stands up a team: create classifies the root, spawns and briefs the lead

- **Teams:** `[agent:team create]` with a brief now spawns the team's lead itself, in the root, on the stock lead template, and tells it in its first turn whether the root is a new project or one it is taking over, pointing it at "First turn on a fresh team" in its prompt. The caller sees one line ending "Ask <lead> for your first ticket." and needs no spawn grant of its own. A lead name already in use is refused before anything is written; a spawn that fails leaves the team on disk and says how to retry.
- **Teams:** the stock lead prompt gains a "First turn on a fresh team" section: on a new root the lead confirms the brief and files the suite runner first; on a taken-over repo it reads the README, manifest, test runner and CHANGELOG before asking anything, and asks only where the repo and the brief disagree. Either way it sends one notify-user and stops.
- **Teams:** `[agent:team create <name> root:<path>]` now classifies its root: an absent leaf under an existing parent, or an empty directory, is created and git-init'd with one empty commit so a per-ticket hand can take its first worktree; a repo with commits is taken over with nothing under it written; a directory with files but no repo, a repo with no commits, a file, or a missing parent is refused with nothing created. With a brief, the reply says which — `(new, git init'd)` or `(existing repo, untouched)`. Before, create refused any root it had not been handed as an existing directory, and a worktree hand on a commitless root failed its first ticket.

## 5.48.0 — 2026-09-09 — The reviewer boots in the ticket's worktree, a cut-off intent is never fired, and dependency-free repos pass the suite gate

- **Teams:** a team reviewer now boots with every skill off, as the hand and lead already do; a reviewer template can still name its own list. Before, the reviewer seat inherited the box's whole skill roster.
- **Messaging:** an intent whose body was cut short by a turn interrupt (`[Request interrupted by user]` landing mid-body) is no longer fired on the fragment: the seat gets one note naming the verb and asking for a re-emit. Before, a `prompt-save` cut mid-word saved the fragment and reported success.
- **Messaging:** clicking a seat's ✉ badge while that seat is mid-turn or compacting now keeps the badge, shows a tip saying why, and logs it, instead of clearing the badge and queueing a flush that the seat's next prompt usually pre-empted — the click that appeared to do nothing.
- **Teams:** a project that declares no dependencies no longer needs a `node_modules` directory to pass the ticket loop's suite step — the gate that linked the root's dependencies into a worktree refused every ticket on a dependency-free repo, and warned on every seat spawn.
- **Teams:** the stock hand and lead templates now deny every tool a ticket seat cannot use (scheduling, push, remote trigger, plan mode, worktree switching, AskUserQuestion, EndConversation, SendFeedback, the task list, and the rest), keeping only Read, Edit, Write, Glob, Grep, Bash, Agent, SendMessage and ListAgents. The list is pinned against the tool catalog, so a tool added to Claude Code stays off on ticket seats until it is deliberately allowed. Before, tools added since the list was written came up on. Both templates also declare an empty plugin list, so a ticket seat no longer inherits every shipped plugin's bundle (clodex-plugin-builder rode on every hand and lead).
- **Sessions:** a message drained into a seat at boot that lands as pasted text instead of submitting (a `--resume` replaying a long transcript brings its input loop up after the drain) now gets one Enter nudge a few seconds later, once the seat is quiet, no turn has started and you have no draft of your own open, so the reboot notice no longer sits in the composer waiting for you to press Enter — and a line you were half-way through typing is never submitted for you. Logged as `boot-drain nudge for <seat>`.
- **Teams:** a ticket's merge notice on a repo with no CHANGELOG.md now says so, instead of telling the lead on every merge that an entry is owed.
- **Teams:** the loop's reviewer now boots inside the ticket's worktree, with the ticket's task dir (spec and diff) added as a readable directory, so a reviewer running without permission bypass reads its subject without a directory-access prompt. Before, it booted at the team root and the CLI blocked every read of the worktree until the operator granted it by hand. A manual `[agent:team-review]` is unchanged.
- **Teams:** `[agent:team create <name> root:<path>]` takes a body: the kickstart brief. With one, the team is born with its hand per-ticket (a branch, worktree and seat per ticket) and the brief saved as `prompts/append/team-project.md`, which the stock lead and hand templates read at boot — the two manual follow-up steps the docs used to list. Without a body nothing changes. A brief that cannot be saved leaves no team behind.

## 5.47.0 — 2026-09-09 — A new team's lead boots lean: the stock lead template

- **Teams:** spawning a team's lead by name with no `template:` now boots it on the lead role's template, stock `clodex-team-lead` by default: Opus, every skill off, the team, monitor and run-tests execs granted, `spawn` on and the privileged intents off. Before, a bare spawn gave the lead the spawner's box default (on a Fable box: Fable 1M with every skill and plugin and no exec grants), which is the most expensive seat a team can have carrying its whole context. An explicit `template:` still wins, and `team create` now records `clodex-team-lead` on the lead role, so the roster shows it.

## 5.46.0 — 2026-09-09 — A new team costs nothing to set up: role model by alias, a portable suite digest, lean hands

- **Teams:** `[agent:team role-set <role> model:<id>]` (and `role-add`) derives the role's seat template with that `--model` and points the role at it, so a lead never writes template JSON to change a hand's model. Aliases: `opus`, `sonnet`, `haiku`, `fable`; a new role with no template derives from the shipped `clodex-team-hand`.
- **Teams:** `clodex-run-tests` is now a shipped bin that runs the project's own `scripts/run-tests.js` (the merge gate's runner) and prints the one-line digest, so it works on any team, and the stock hand template grants it together with `clodex-monitor`. The clodex repo's team-local def is unchanged.
- **Teams:** the stock hand template is lean: `--model claude-opus-5` and every skill off. `"disabledSkills": ["*"]` in any template turns off every skill Clodex has seen on this box at spawn time (injected skills excepted), so a template can say "no skills" without naming them.

## 5.45.0 — 2026-09-09 — Keep-warm no longer pings a 5-minute prefix, and new seats skip the trust prompt

- **Cache busts:** the bundled wirescope proxy is now v0.6.65: keep-warm pings are a labelled request kind (excluded from turn counts, the replay stash and bust lineage, and shown as their own cost line on the proxy status), and the proxy applies the same no-ping rule for a prefix whose TTL is not longer than the ping margin.
- **Keep-warm:** a hold no longer pings a prefix whose cache TTL is not longer than the ping margin. After an autocompact the replayable request carries 5-minute markers, and a perpetual hold pinged that pre-compact prefix every minute until the next real turn (measured: 152 pings, about $21, on one seat overnight).
- **New seats:** a Claude seat spawned into a folder the CLI has never seen no longer stops at the "trust this folder?" prompt; Clodex marks the seat's cwd trusted before the spawn, the same way the docker image already does for the whole container.

## 5.44.2 — 2026-09-09 — Bundled wirescope v0.6.64: no more unmarked first thinking rounds

- **Cache busts:** the bundled wirescope proxy is now v0.6.64, which keeps a message-level cache marker on a turn's first thinking round when the settled pin is at full budget; before this, such rounds re-read the whole history uncached (measured: 134 rounds, 13M uncached tokens over three days, almost all on hand seats).

## 5.44.1 — 2026-09-09 — Manage Plugins Help popover fixed, and the teams checklist matches `team create`

- **Manage Plugins:** the Help popover now opens above the dialog and stays open when clicked; it used to paint behind the plugin list, and a click on it closed both.
- **docs:** the teams checklist now matches what `team create` writes (lead, hand and reviewer are seeded; the hand becomes per-ticket with `role-set`, not `role-add`) and points at the team-bootstrap skill in the plugin library; the README's plugin list defers to the library instead of enumerating it.

## 5.44.0 — 2026-09-09 — Two Clodexes on one box: CLODEX_HOME, CLODEX_DATA_DIR and CLODEX_LABEL

- CLODEX_LABEL names an instance on the peer wire, and docs/recipes/two-instances.md is the recipe for running two Clodexes on one box.
- CLODEX_DATA_DIR moves the desktop app's settings and session store too, so a second Clodex can run beside the first.
- CLODEX_HOME now moves the whole ~/.clodex root for the app, every child it spawns, and the tickets and memory boards, not just the standalone scripts.

## 5.43.0 — 2026-09-08 — Manage Plugins says where each plugin comes from and shows its README

- Editing a template's cwd (typing or Browse) no longer greys out its tool and skill rows again or resets what is ticked: the redraw keeps the template treatment from the previous release.
- Manage Plugins marks each row with where the plugin comes from: built in, the clodex-plugins library, another GitHub repo, or a local folder.
- Every plugin that ships a README gets a Help button in Manage Plugins that shows it in a popover.

## 5.42.0 — 2026-09-08 — The github plugin moves to the library, and a template keeps its gates wherever it boots

- The built-in github plugin is removed from core; it now installs from the clodex-plugins library (Settings, Plugins, Library, github). Seats that list it keep the id and pick the library copy up once installed.
- `[agent:team role-add]` and `[agent:team role-set]` now take `dispatch:standing|spawn|worktree` and `cwd:<rel>` beside `prompt:` and `template:`, so a team bootstrapped entirely from intents can mint a worktree hand without the roles popover — previously a role added by intent could only ever be standing.
- The template editor no longer greys out a tool or skill that the template's cwd denies through its own .claude/settings.json: a template travels to other directories (a ticket seat boots in its worktree), so those rows stay toggleable and are saved with the template instead of being dropped. Live-session popovers keep the read-only treatment, since there the cwd is fixed.

## 5.41.0 — 2026-09-08 — An agent can bootstrap a team from intents, and a hand lives in its worktree

- A team lead can now write its team's templates and prompts from intents (`[agent:team template-save <stem>]`, `[agent:team prompt-save system|append <stem>]`, plus the matching `-rm` verbs, which refuse to remove a file a role still names), completing the intent path from `[agent:team create]` to a working role without the drawers.
- A ticket seat now boots inside its own worktree instead of the shared checkout, so its shell starts where it works and it no longer loads the repo's local `.claude/CLAUDE.md` on every turn; a seat whose tree was removed by hand resumes in the shared checkout it came from instead of failing.
- A seat granted the new privileged "Create teams" intent can mint a team from `[agent:team create <name> root:<dir>]` and a lead can hand off with `[agent:team set-lead <seat>]`, so an agent can bootstrap a team for another project end to end (create, gather, add roles) without the operator clicking through Create Team….

## 5.40.0 — 2026-09-08 — Codex seats pick their skills and plugins like Claude seats do

- A Codex seat's Skills… menu entry now opens the same Custom skills editor a Claude seat has (the Claude-only skill roster stays out of it), so skills picked at creation can be changed later; and loading a template into the new-session dialog now fills the system and append prompts for a Codex seat too, which it always consumed but never received from a template.
- New-session and Edit dialogs now show a Codex seat the sections Codex actually honours: Custom skills (delivered since 5.39.0) and Plugins (which the seat already consumed but could not be chosen — every shipped plugin was ticked silently). Claude-only settings — skill roster, subagents, tools, wire stripping — stay hidden for Codex rather than pretending to apply. The gates come from one per-CLI capability table, so a third CLI is a row.

## 5.39.0 — 2026-09-08 — Codex seats get their skills, and a team template is edited where it lives

- Codex seats now get the skills you select for them — the same library and plugin skills a Claude seat gets, listed in the seat's instructions with the path to each and read on demand. Delivery is one adapter per CLI, so a third CLI is an adapter, not another spawn block.
- Templates the team owns (the copies Gather makes under `~/.clodex/teams/<name>/templates/`) now show in the Templates drawer under their team and are edited and deleted there — that copy is the one a ticket seat is spawned from. The library row it was copied from says which team shadows it, so an edit no longer lands in a file nothing reads.

## 5.38.0 — 2026-09-08 — copying Polish out of a seat no longer comes out as mojibake

- Keep-warm rows in the IPC log now fit on one line and say which seat they are about: the seat name, then a short session id, then the ping. They used to repeat one 36-character session id three times — twice as a badge with an arrow between a thing and itself, once more in the text — and if the seat had cleared since the hold was armed, the name was missing entirely and only the raw id showed.
- Copying non-ASCII text out of a CLI running inside Clodex (e.g. Claude Code's `/copy`) no longer comes out as mojibake when Clodex was launched from Finder: sessions now get a UTF-8 character set when the app inherited none. (#10)
- Preferences ▸ default session settings now lists every skill any agent on this box has discovered, not just the built-in seed — so a runtime-discovered skill like `design` or `dataviz` can be unchecked in the defaults instead of arriving enabled on every new agent with no way to opt out. The list survives a restart, so a box with no agents running still offers it.
- The wirescope `/_session` page renders each tool call's inputs as fields (a Bash description, a file path, a search pattern) instead of one JSON blob — wirescope v0.6.63 vendored.

## 5.37.0 — 2026-09-08 — your plugins tell you when they've moved on

- Manage plugins tells you when a plugin you installed from the Clodex library has a newer version: the row reads `Update available (1.1.0 → 1.2.0)` and the Plugins menu's `Manage plugins…` carries the count. Nothing updates itself — the row's existing Update… button is still the only way anything is replaced, and the badge and count clear as soon as you click it.
- Dictation is still marked as voice-originated after you switch to another session and back while the recorder is running — the marker used to go missing on that round trip.

## 5.36.1 — 2026-09-08

- The ntfy plugin is no longer built in; it lives in the clodex-plugins library (Manage plugins ▸ Browse the Clodex library) for anyone who wants it.

## 5.36.0 — 2026-09-08

- New built-in plugin: ntfy. Point it at an ntfy topic and every message (a GitHub webhook rendered by ntfy, for instance) becomes an operator inbox note and, if you name one, a DM to a seat, with the text fenced as untrusted. No polling; it resumes from the last seen message after a restart.
- **Bundled wirescope updated to v0.6.61: the session view stamps every message with a wall-clock time derived from the capture series.**
- [agent:gh issue <n>] keeps its untrusted fence intact on issues with many labels, and says so when a comment's text is withheld for lack of room.
- The plugin library's GitHub repo is one click away: a link in Manage plugins ▸ Browse the Clodex library, and a Help menu with Clodex and clodex-plugins on GitHub.
- Ticket seats (hands and reviewers) load exactly the plugins their template checks. Before, a template's unchecked built-in bundle (Clodex Plugin Builder, with its agent) was loaded into every ticket seat regardless.
- Rename… now renames the seat for real: its name changes in the sidebar, in `[agent:who]` and DM addressing, and its messages, memory, pending DMs and reminders move with it; the seat restarts on the same conversation and is told its new name. Ticket seats and seats holding an open ticket cannot be renamed.
- Plugins can raise a note in the operator inbox (`host.notify.user`), tagged with the plugin's id, under the same size rule as `[agent:notify-user]`.

## 5.35.9 — 2026-09-07

- Plugin skills now carry their companion files (scripts, references, assets) into the seat's plugin directory, so a skill that calls a bundled script works instead of pointing at nothing.
- The GitHub plugin gains [agent:gh issues] and [agent:gh issue <n>]: read-only, with the issue body and comments fenced as untrusted text so a reporter cannot smuggle an intent into an agent's turn.

## 5.35.8 — 2026-09-07

- New Session dialog: checklist checkboxes are checkbox-sized again instead of stretching across their column, and the rows read at full text colour like the same lists in Preferences.

## 5.35.7 — 2026-09-07

- New Session dialog: tool, skill and agent checkboxes sit beside their names again instead of stacking above them.
- Preferences gains Default skills and Default agents beside Default tools, and "Clodex optimized" now starts every new session from all three sets (built-in agents default to Explore and general-purpose only). Enable more per session under Advanced.

## 5.35.6 — 2026-09-07

- The quota chip now shows every window at a glance — `5h:0% | W:76% | F:86%` (5-hour, week all models, week Fable) — with per-window resets in its tooltip.
- **Bundled wirescope updated to v0.6.60: the status-bar quota chip no longer says "rate-limited Nm ago" for a refused startup probe.** Claude Code fires a 1-token quota probe at startup and after clear/resume, and Anthropic refuses about half of them; the proxy now records those separately (`last_429_probe`) and stamps `last_429` only when a real turn is refused, so the chip's rate-limit note means what it says.

## 5.35.5 — 2026-09-07

- First launch shows a short Welcome dialog to pick the default session mode (Clodex optimized or Standard) or skip; Settings ▸ Sessions can run it again.
- The quota chip now reads as a statement ("5h quota 80% used · resets in 40m"), with a recent rate-limit shown last as "rate-limited 2m ago" instead of leading with "requests being refused".

## 5.35.4 — 2026-09-07

- Settings ▸ Sessions: a **Default session mode** (Clodex optimized / Standard) that the New Session dialog opens on.
- Keep-warm pings now show in the IPC traffic tab with their outcome (warm hit or cold re-cache, tokens, TTL), as do ping failures and the hold stopping.
- The embedded wirescope now strips only the claude_design MCP server, so your own MCP servers stay enabled and the per-session '--strict-mcp-config' notice stops appearing; a wirescope left running from before the upgrade is restarted once to pick this up. The remaining fallback notices are reworded for operators, and the setting is now labelled "Disable claude_design MCP".

## 5.35.3 — 2026-09-07

- New Session opens with Name, Type, Folder and a Mode selector (Clodex optimized, the default, trims the tool roster and enables wire stripping; Standard runs the CLI untouched); everything else now lives under an Advanced section, opened automatically when editing a template or reopening a configured seat.

## 5.35.2 — 2026-09-07

- Manage Plugins library rows: Update names the installed ref in its trust warning, a registered plugin says "unregister it first", and installing one row no longer refetches the whole catalog.
- **Codex sessions' replies reach Clodex again.** Intents (`[agent:dm]`, `[agent:task done]`, …) and the activity/spoken signals were silently dropped, because the current Codex CLI writes replies in a shape the transcript reader did not recognise.
- When the bundled proxy can no longer refresh the Claude login, a sidebar banner says so and names the fix (`claude login`) — previously keep-warm holds just died quietly at the next token lapse.

## 5.35.1 — 2026-09-07

- **Bundled wirescope updated to v0.6.59: keep-warm holds survive an OAuth token lapse.** The proxy now spends a cheap one-shot turn after the access token expires so idle seats refresh their credential; before this, every hold on an idle box died at the first lapse (04:26 this morning) and the next turn paid a full cold re-cache.

## 5.35.0 — 2026-09-07

- The drawer's Console tab works from the browser: a seat's Bash command output and live preview are read-only reads of that seat's own records, and a web client that can already open a shell on the box could always see the same thing.
- Manage Plugins can browse the Clodex plugin library (github.com/avirtual/clodex-plugins) and install or update any of its plugins with one click; custom plugins still install from any public GitHub repo.
- Codex sessions get the Intents and Exec-command selectors — in New Session, in Edit Settings and in the session ⚙ menu. Both were already enforced for Codex at runtime; only the UI hid them. Edit Settings also no longer clears a Codex seat's intent allowlist when you save an unrelated setting.

## 5.34.0 — 2026-09-07

- The plugin verifier (plugins/tools/verify.js) counts an intent verb as a registered surface, so a plugin whose only surface is an `[agent:…]` verb passes the "registered at least one surface" check instead of failing it while the same run lists the verb.
- Install from GitHub… explains how to install a plugin that lives in a folder of a repo: paste the folder's GitHub URL (`…/tree/<branch>/<folder>`) or write `owner/repo@ref:folder`, and the hint under the field says what @ and : pick.
- The built-in Clodex Plugin Builder is at 0.2.2: the create-plugin skill now writes the `surfaces` table a plugin with a renderer half needs so its buttons and panels work from the browser (an undeclared method answers "plugin method not available on this surface"), shows how to install a plugin that lives in a folder of a repo, and no longer tells you a renderer half is desktop-only. It also quotes the exact refusal Clodex prints when a registered symlink blocks a GitHub install of the same id, so the message can be searched for.
- The Plugins dialog's inline buttons — Cancel / Resolve / Install under Install from GitHub…, each plugin's Settings / Update / Unregister and the settings panel's Save — use the dialog's own button style instead of the browser default, with Cancel on the left and the accent-coloured Install on the right.

## 5.33.0 — 2026-09-06

- **The roles popover shows what each role uses, and who owns it.** Every role row lists its system prompt, template, append stems and exec commands with a badge: **team** for a piece under `~/.clodex/teams/<name>/`, **library** for one borrowed from the shared library, **plugin** for a namespaced ref, **missing** for one that resolves nowhere. The list is the Gather plan, so it matches `[agent:team gather dry]` line for line and flips to team when Gather is applied.

- One rule decides a seat's system prompt on every spawn path: the template's system prompt when it names one, the role's prompt otherwise, and a role prompt that did not become the system prompt is appended after the team block, so nothing is dropped. Team preflight notes a role whose prompt and template disagree. The stock team and templates are unaffected.

- Team preflight now checks the template's system prompt too: a template naming a system prompt that is installed nowhere is a warning, since that seat would boot with no system prompt at all, and a team's own copy is noted like the role prompt and append pieces already are.

- Team preflight leaves plugin-namespaced prompts to the plugin: a template composing a plugin append prompt is no longer told to write the file, and the same rule the runner uses decides what counts as a plugin reference.

- **Gather makes a team own what it uses.** `[agent:team gather]` from the lead seat, or the Gather button on the roles popover, copies every library piece the team's manifest references — role prompts, project knowledge, seat templates, exec defs — into `~/.clodex/teams/<name>/` under the same stems, where the team-first rule picks them up on the next spawn. Nothing is rewritten and nothing is overwritten: pieces the team already owns are kept, plugin-namespaced refs are skipped, and `gather dry` shows the plan first. A gathered copy of a stock prompt no longer receives upstream fixes; delete it to fall back to the library.

- **A team directory now holds everything a team owns.** `~/.clodex/teams/<name>/templates/` and `exec/` join `prompts/`: a role's template stem, a seat's `[agent:spawn … template:<stem>]` from inside the team, and every exec grant a team seat runs resolve against the team's directory first and the shared library second, by the same rule as prompts. Plugin-namespaced refs are unchanged, nothing is listed machine-wide, and no new authority is created: what a seat may run is still its operator-set grant. Team preflight says which templates and exec defs are the team's own.

- **A team carries its own prompts.** `~/.clodex/teams/<name>/prompts/system/` and `prompts/append/` now shadow the shared library: a role's prompt stem, or an append stem in a seat template, resolves against the team's directory first and the library second, so two teams on one machine can each keep their own project knowledge under the same stem, and a team's own copy of a prompt is never refreshed under it by an upgrade. Plugin-namespaced refs are unchanged. Team preflight says which prompts are the team's own.

- A launch no longer rewrites a project's ticket board when the legacy team-board migration has nothing to copy or re-sync; the board is written only when a pass changed it.

- **Two tickets in flight no longer stall the second one's merge on CHANGELOG.md.** Every ticket adds its bullet at the top of Unreleased, so the second merge always conflicted there and the loop escalated to the lead. The loop now recognises that shape — the only conflicted file is CHANGELOG.md and both sides only inserted lines — keeps both bullets with the earlier ticket's first, finishes the merge and says so in the merge notice. Any other conflict still escalates.

- **A ticket whose suite goes red once is measured again before it is sent
  back.** A full run on a busy box can starve a timing test that the branch
  never touched; the loop now re-runs the suite once, proceeds to review if the
  second run is green and says so on the record, and rejects with both runs'
  failing names when it is red twice. The post-merge check on master is not
  re-run: a red master reverts first.
- **The Console tab opens at the newest call.** Expanding the drawer onto the
  Console used to land at the oldest of the calls it shows, so reaching the
  current one meant scrolling through everything above it. It now opens at the
  bottom and keeps following as calls land; scroll up and it stays put, scroll
  back down and it follows again. The command line of each block is drawn in
  amber at normal weight instead of bold, which reads more easily in the
  monospace pane.

- **Manage Plugins fits the screen.** The Register / Install / Open Folder /
  Re-scan / Close bar stays at the bottom while the plugin list scrolls on its
  own, the dialog is wider and can be resized, and each row is shorter: the
  description is clamped to two lines and the registration path to one, with
  the full text a hover away. Warnings on a row are never clamped.

- Manage Plugins ▸ Install from GitHub… now works from the browser frontend too: Resolve, Install, Update… and Remove are offered on the web surface with the same warning-before-install flow, and the warning says the code will run on the Clodex host the browser is connected to. Registering a folder by path stays a desktop action.

- A plugin installed on a box shows its buttons and panels in the browser frontend too: a renderer half that is not part of the shipped bundle is read from the plugins folder and loaded in the page, so a plugin installed from GitHub or registered by path works from a remote browser the same as on the desktop.

- In the browser frontend the "Clodex vX" line stays at the bottom of the sidebar footer; plugin buttons that appear after the page loads are inserted above it instead of below.

- Clodex now ships the Clodex Plugin Builder as a built-in plugin, off by default: tick it onto a seat and /clodex-plugin-builder:create-plugin scaffolds a plugin, wires the surfaces you ask for and verifies it against the real loader when a checkout is present, with a subagent that reads the contract so it never lands in the seat's own context. No more cloning a repo or pointing the agent at the integration docs to build a first plugin.

## 5.32.0 — 2026-09-06

- **A seat spawned for a ticket now receives its spec once.** It used to get a second copy a second later, marked as a replay and telling the hand an earlier incarnation might have done the work; that copy now goes only to a seat that was actually respawned.
- **The `thinking` and `toolInputs` plugin grants now do something**: a session-scoped plugin the seat has granted them receives the turn's thinking blocks and its tool calls (name plus one clamped argument) as extra fields on the turn-text feed, absent when ungranted; a request that carried only tool calls now reaches a plugin granted tool inputs. The Plugin Access label for tool inputs no longer claims file contents.
- **A plugin can declare which capabilities it reads** (`"reads": ["turns"]` in its manifest), and the seat's Plugin Access block dims the grants it never reads instead of offering all three as equals; a global-scoped plugin that declares reads is refused at load with the fix named.
- **Install a plugin from a public GitHub repo** from Manage Plugins ▸ Install
  from GitHub…: paste `owner/repo`, `owner/repo@ref` or a github.com URL,
  Resolve shows what would land and a plain warning that the code runs with the
  app's full authority, and Install places it turned off until you enable it
  from its row.
- **A plugin installed from GitHub shows where it came from, and its row offers
  Update… and Remove**: Update re-resolves the same repo and ref, shows old → new
  commit with the same warning before anything is replaced, and a running
  plugin's row says a restart is needed; Remove deletes the fetched folder after
  one confirm.
- **Update… on a plugin fetched from a collection repo says it is up to date when the plugin's own files did not change**, instead of offering to re-download identical files every time the repo gets a commit elsewhere.
- **A plugin's skills and subagents reach the CLI under the plugin's own version
  and description** instead of a `0.0.0` placeholder, so the CLI's plugin listing
  names what is installed.
- **Move Session… on a seat's context menu restarts it in another folder,
  keeping its configuration and conversation.** If the restart in the new folder
  fails, the seat stays in the sidebar as a retry/forget row rather than
  disappearing until the next launch.
- **A moved seat's old and new team leads are told it left and arrived**, so
  neither lead's roster goes quietly stale when a move changes team membership.
- **New Session refuses a taken name as you type and keeps the dialog open on
  any refusal.** The field now says whether the name belongs to a live session
  or an archived one and greys out Create, and a create that is refused anyway
  leaves the whole configured form on screen with the reason under the field —
  instead of closing the dialog and losing it behind an alert.

## 5.31.1 — 2026-09-06

- `[agent:spawn … template:]` can name a plugin template.
- **The shipped hand prompt tells a hand to delegate lookups and red-proof
  loops to subagents** when the Agent tool is on its seat, and to keep every
  edit and commit itself — the seat's bill is requests times carried context,
  and a throwaway subagent returns one result instead of ten. It also stops
  claiming a ticket worktree has no `node_modules`: a single test file runs
  raw there, and only the full suite goes through the granted command.

## 5.31.0 — 2026-09-05

- **The Agents and Skills menus, and the Prompts…/Templates…/Exec Commands…/Inbox…
  items under Window, are replaced by one Library menu** with a submenu per kind;
  each lists the library's own entries first and then every contributing plugin's
  content under the plugin's name. Show IPC Traffic… (Cmd+Shift+B) now lives under
  View. Team roles can now name a plugin template.
- A plugin can now ship prompts and templates alongside its skills and agents,
  listed under the plugin's name wherever the library is offered; a template from
  a plugin starts a seat that holds the plugin. Content from a plugin in your own
  `~/.clodex/plugins/` is editable in the app and saves back into the plugin
  folder; content from a built-in plugin is read-only, with a reveal-folder action
  instead.

## 5.30.1 — 2026-09-05

- **Template editor: the tools allowlist is now editable** (it was saved-only). A
  reviewer template's list is still intersected with the read-only cap.
- A hand seat that receives rework past ~150k context now journals and compacts
  before continuing, instead of working the rework in a context that no longer
  fits; and the red-proof rule says to commit first.
- **Plugin docs and scaffold cover skills and agents bundles**: the launchpad
  README, the capability list and the API contract describe the folder layout and
  the per-seat visibility rule, `scaffold.js --skill` writes a starter skill, and
  `verify.js` reports what bundle a plugin folder carries.

## 5.30.0 — 2026-09-05

- **Reviewer seats can carry a shell, with mutating commands blocked.** A second
  reviewer template, `clodex-team-reviewer-shell`, spawns with Bash for
  git/ls/cat/sed/`node --test` so a review can measure instead of deriving;
  writes, deletes, commits, package managers and network fetches are refused by
  the CLI. Pick it per ticket with `reviewer:clodex-team-reviewer-shell` on task
  add or task start. The default reviewer is unchanged, and remains the one to use where a
  shell is not wanted.
- **Preferences ▸ Env no longer truncates the variable name.** The name column
  took a fixed third of the row, so a long `CLAUDE_CODE_*` key was cut to an
  ellipsis while a five-letter value sat in the rest of the row. The name now
  takes what it needs and the value takes the rest; both carry the full text as
  a tooltip.
- **Clodex ships default env vars for wrapped seats** (token reminder off, turn
  updates off, bash audience note off, cozy teapot relaxed, stream idle timeout
  30 min) into the global scope on first launch; edit or delete them in
  Preferences ▸ Env and the change sticks across launches; Restore shipped
  defaults brings back any you deleted.
- **A plugin can now ship its own skills and agents, and a seat sees them only
  when it has that plugin.** Drop `skills/<name>/SKILL.md` and `agents/<name>.md`
  into a plugin folder and they arrive namespaced by the plugin's id — invoke a
  skill as `/<plugin-id>:<skill>`, delegate to an agent as
  `<plugin-id>:<agent>`. A seat whose plugin list excludes the plugin never sees
  either, and disabling the plugin drops them at that seat's next start. A folder
  carrying only skills or agents is now a valid plugin, so a pure content pack
  needs no code. Those skills and agents now also SHOW: the Skills and Agents
  checklists (New Session, Edit Session, the per-session popovers) and the two
  library drawers group them under their plugin's name, listed rather than
  toggleable — a seat that has the plugin sees them marked as arriving with it,
  and a seat that does not sees what enabling it would add.

## 5.29.1 — 2026-09-05

- **A pipe planted in an agent's memory folder no longer hangs the app itself.**
  The 5.29.x fix covered the memory overlay; the same blocking read was still in
  the core store, which runs at agent boot and on every memory recall — a pipe
  there froze Clodex rather than one panel. Recall now also refuses hardlinked
  units, which the overlay already hid, so the two agree on what counts as a
  memory.

- **Editing a session while a plugin is enabled elsewhere no longer drops that
  plugin from the session on save.** A plugin a session used but that was
  globally off had no row in the dialog's Plugins list and was carried through
  the save untouched — unless someone enabled it, in another window, while the
  dialog sat open, in which case saving quietly removed it from that session.
  Each dialog now saves against the list it actually drew, and so do the
  Intents… and Plugins… popovers, which had the same gap.

- **The memory viewer no longer hangs when a pipe is planted in an agent's
  memory folder.** An agent writes that folder itself, and opening a named pipe
  there used to stall the overlay until something wrote to it; such an entry is
  now skipped like any other non-file. In the same vein — omitted from 5.29.0's
  notes — a memory file that has more than one name on disk is refused as well,
  so a store restored by `rsync --link-dest` or by de-duplicating backup tooling
  can show up empty; copy the files instead of hardlinking them.

## 5.29.0 — 2026-09-05

- Clodex now ships stock skills (first: clodex-plugin) into `~/.clodex/skills`
  on launch; edited copies are never overwritten, same as team prompts.
- Custom plugins now reach only the seats that tick them: a plugin loaded from
  `~/.clodex/plugins` or a registered folder is off by default for every seat,
  while the plugins shipped with Clodex stay on. Seats that never had a plugin
  list lose custom plugins until ticked under 🔌 Plugins…, and such a seat's
  next save also drops any capability grants it held for one.
- A plugin's sidebar footer button is hidden on a seat that does not have it,
  instead of dimmed.
- **The memory viewer no longer follows symlinks out of an agent's memory
  folder.** An agent writes that folder itself, so a link planted there used to
  be read and its contents shown to you as if it were a memory. Entries that
  resolve outside the folder are now skipped: they are not listed, their text is
  never displayed, and nothing is deleted. An agent folder that is itself a link
  to another agent's folder is refused too, so one agent's memories can never be
  shown under another's name. Real memories are unaffected.
- Plugins get `rhost.lib.renderMarkdown`, a safe markdown-to-DOM renderer:
  headings, lists, tables, fences, inline styles and allowlisted links, never
  raw HTML.

## 5.28.0 — 2026-09-05

- **Live Bash output now shows up for concurrent calls that run the same
  command.** Fan a subagent out over N agents all running one command and those
  calls used to show the "could not be told apart" row for their whole run; they
  now stream, each row carrying its own call's output. Calls that genuinely
  cannot be told apart still refuse rather than guess.
- **Each seat now decides which plugins it has.** The `⚙ session ▾` menu grows a
  **🔌 Plugins…** entry — the seat's plugin list, where you already edit its
  tools, skills and intents — and **Codex seats have it too**, which is the only
  place they can edit that list. New and Edit Session grow a **Plugins** list
  above Intents, and so does the 🔒 Intents popover. Untick a
  plugin for a seat and it contributes nothing to it: no rows in that seat's
  intent list, no grammar in its prompt, no fired verbs, no turn feed. Its
  intents are grouped under its name when it is ticked, so a box with thirty
  plugins does not put three hundred rows in front of you — the plugins you have
  not ticked are one line each. Plugin Access rows follow the same tick: a
  plugin the seat does not have offers it no grants. Unticking is remembered as
  an explicit list, so a plugin installed later does not quietly appear on that
  seat; re-ticking brings the plugin back but not the verbs you had chosen for
  it, which you pick again. Seats you have never edited are unchanged and keep
  every plugin, exactly as before this release. The chrome follows the same tick:
  a plugin's sidebar button dims while a seat that does not have it is active,
  and clicking it says so rather than doing nothing — the button never moves, so
  the footer does not jump as you hop between seats. Its drawer will not open
  from such a seat, and a drawer left open closes when you switch to a seat
  without that plugin. With no seat selected everything is live again.

- **A plugin can now be registered from any folder on disk.** Manage Plugins has
  a **Register Plugin…** button: pick the plugin's folder — a git checkout, a
  downloaded directory, anywhere — and Clodex validates its manifest and links it
  into `~/.clodex/plugins` without copying it. Its row says where it points and
  offers **Unregister**, which removes only the link and never touches your
  folder. Registering is refused rather than half-done when the folder is not
  named for the plugin's id, when the id belongs to a plugin built into Clodex,
  or when something already holds that name. The button is on the desktop app
  only, and a plugin registered this way has no browser UI when you reach Clodex
  from a phone or another machine.

## 5.27.0 — 2026-09-04

- **The Console tab now shows a running command's output while it runs.** Until
  now output arrived only when the call finished, so a 465-second release
  command showed nothing at all until it ended. A live preview of the command
  now appears as soon as it starts producing output, below the finished blocks
  and marked as still running, and is replaced by the complete record the moment
  the call ends. The preview scrolls with the command, so what you see is the
  latest output rather than the first screenful. Output is matched to the call
  that produced it exactly, never by guesswork: on the rare occasion Clodex
  cannot be certain which running command a file belongs to — two identical
  commands at the same moment — it shows the command with a running timer and no
  output, rather than risk showing you one command's output under another's.
  The preview is a preview: because the CLI deletes the file it is read from at
  the instant the command finishes, the last few lines may only appear in the
  finished block that replaces it — which is the one that is kept. A command
  still running is never captioned as having printed nothing, since it may
  simply not have printed yet. Nothing is watched or recorded unless the Console
  tab is actually open.
  Calls a seat runs itself stream this way, in the foreground and in the
  background alike; a call made by one of its SUBAGENTS does not yet, and still
  arrives complete when it finishes, as before.

- **The Console tab now shows the output of Bash calls the CLI ran in the
  background.** Under parallel load the CLI quietly moves a Bash call to the
  background, and its output never reaches Clodex through the usual channel — so
  until now those blocks were empty and 5.26.0 could only caption them as lost.
  The output is still on disk in the task's own file, so Clodex reads it back and
  shows it. A background command that failed now reports its real exit code,
  where before every background call was drawn as a success. The cases that used
  to look identical are now distinct: output recovered, the command genuinely
  printed nothing, and the task file is gone so nothing can be recovered. Where
  the task file carries no exit line the block says so and presents what it has
  as the output "as of this read", rather than claiming the command finished or
  that it printed nothing — the file may still be filling. Such a block now also
  UPDATES as the file fills, instead of being drawn once with whatever the first
  poll happened to catch and then going stale for the rest of the run. Very large output is
  capped like any other block, keeping the END of the file — where a build's
  errors and its exit line are — and saying how much of the whole it is showing.

## 5.26.0 — 2026-09-04

- **A new Console tab in the bottom drawer shows what a seat's Bash tool actually
  ran.** The CLI renders its own Bash calls as a few scattered truncated lines;
  this shows one block per call with the full command and its complete output
  (stdout and stderr interleaved as they happened), how long it took, and — the
  part the CLI's inline view hides hardest — the exit code and error text of the
  commands that FAILED. Per-seat like the Terminal tab: each agent shows its own,
  and switching sessions switches the content. The tab appears only for Claude
  seats, since that is where the data comes from, and only in the desktop app —
  the browser surface cannot serve it.
  Output arrives at completion, not as it streams, so a long-running command
  shows nothing until it finishes. When the CLI truncates a very large result the
  block says so and reports the full size. Parallel Bash calls are each recorded as
  their own file, so concurrent calls cannot overwrite or splice each other. The
  CLI does sometimes run one in the background instead, and then its output never
  reaches Clodex at all — the block says so, rather than looking like a command
  that printed nothing. If a seat runs more calls than one refresh can carry, the
  pane marks how many it skipped rather than dropping them silently.

## 5.25.0 — 2026-09-03

- **Low-contrast terminal output is now floored at a readable ratio.** The CLI
  paints its assistant-row bullet in pure black, which on the dark themes sat at
  1.23:1 against the background — a hole where the bullet should be. xterm now
  lifts any foreground that falls below 4.5:1 against the cell it sits on, so
  dim greys and near-invisible glyphs stay legible without changing anything a
  program painted with adequate contrast. Box-drawing characters are exempt, so
  TUI borders keep their colours.
- **Escape now closes the Discover Sessions, Peers, Plugins and Sandbox
  dialogs**, matching New Session, Preferences and Edit Session. Discover was
  the case that surfaced this: Escape did nothing at all and the only ways out
  were Cancel and the X. As before, Escape acts only when a single dialog is
  open — with a second surface raised over one, it closes neither. A drag that
  starts inside the Discover panel and releases outside it no longer dismisses
  the dialog.
- **Intents on the CLI's own bullet rows are highlighted.** The
  highlighter strips the decorator glyphs Claude Code paints ahead of a rendered
  line before it looks for `[agent:…]`, but its list held `⬤` where the CLI
  actually emits `⏺` — a lookalike that was never checked against real output.
  Every intent the CLI rendered under its bullet went unmarked, though it still
  fired. The prompt-echo rows that start with `❯` stay unmarked deliberately:
  that row is the composer, so marking it would light up an intent you were
  still typing.
- **The CLI's prompt echo now follows your theme instead of being a white slab.**
  Claude Code paints every submitted prompt on a light grey background, which on
  the dark themes is a bright slab across the scrollback — worst with heavy
  agent-to-agent messaging, where every injected dm is one. Each theme now
  carries its own echo colours, tinted a step off the terminal background so the
  block still reads as a block. Two limits worth knowing: the recolour happens as
  output arrives, so rows already in the scrollback keep the colours they were
  written with when you switch themes (a restored session is replayed, so those
  do follow); and if a future CLI release changes its echo colours, the recolour
  silently stops and the slab returns.

## 5.24.0 — 2026-09-03

- **Escape now closes the New Session, Preferences and Edit Session dialogs**,
  as does a press on the dimmed area around them. Previously only Cancel or the
  ✕ would do it, which read as the app being stuck. A dialog with a second box
  open on top of it stays put until that box is dismissed.

- **The ⚙ session menu's popovers sometimes took two or three clicks to
  appear.** Picking Tools, Skills, Agents or Intents opened the panel above the
  top of the window, where you could not see it — so the next click closed the
  invisible panel and only the one after that opened it for real. The status
  bar rebuilds itself whenever new numbers arrive, which replaces the ⚙ button
  the panel was measuring itself against; it now measures against the button
  that is actually on screen when you pick. The context breakdown had the same
  fault while its data was loading, and every one of these panels is now kept
  inside the window even when its anchor is gone.

- **A peer's sessions and info panels could open off the top of the window.**
  Both are anchored to a peer header in the sidebar, so a peer sitting high in
  the list opened its panel above the top edge, out of reach. They are now kept
  inside the window like the status bar's panels.

- **Clicking the context, cost or cache-bust segment on the status bar
  occasionally did nothing.** The bar redraws itself whenever new proxy or
  context numbers arrive, and a redraw that landed in the middle of a press
  threw the click away — the segment you pressed no longer existed by the time
  you released the button. The three popovers now open on the press itself, so
  a redraw can no longer swallow the gesture. The wirescope link still opens on
  release, where it belongs.

- **Codex sessions no longer mistake Clodex's own hook file for your
  `.codex/hooks.json`.** Clodex writes its hook config into your project's
  `.codex/hooks.json`, moving any file already there to a `.wb-wrap-backup`
  slot it restores on exit. If a quit skipped that restore, the next launch
  found Clodex's own hook file sitting there and backed *it* up as if it were
  yours — a later cleanup would then "restore" Clodex's hook as your config and
  leave it there for good. Your own config was never overwritten or deleted;
  only the backup slot was ever written. Setup now refuses to back up a file
  that holds Clodex's own bytes, and clears a backup slot already poisoned that
  way, so cleanup removes the hook instead of enshrining it.

- **Restored background tabs no longer come back garbled.** After a relaunch,
  every restored tab except the one that opened focused replayed its buffered
  output into a terminal still sized at 80x24, while the agent behind it was
  running at the real window size. Wrapped text sorted itself out when you
  clicked the tab; a redraw that positions its own cursor — which the Claude
  composer does — did not, so the tab stayed scrambled until the CLI next
  repainted it. Each restored terminal is now measured before its output is
  replayed into it.

- **Cmd+W no longer archives the session hidden behind a dialog.** With
  Preferences, Edit Session, Peers, Plugins, Sandbox, a prompt/agent/skill/exec
  editor, a plugin's own window, or a name-entry box like Save as Template or
  Create Team open, Cmd+W went straight past it and archived whatever session was
  behind it — only the New Session dialog was ever consulted. In the browser
  frontend the same was true of every confirmation and file box. The other window chords read
  that same single dialog, so they shared the cause without sharing the symptom:
  Cmd+T opened a second dialog on top of the one already up, and Cmd+1..9, Cmd+F
  and the cycle chords switched or searched the terminal underneath. The browser
  frontend's Alt equivalents behaved the same way. Every chord now checks every
  overlay: with a dialog open they do nothing, and Cmd+W still closes the New
  Session dialog when that is the only thing open.

- **The sessions.json backup now holds the state from before the app started,
  not from one write ago.** The `.bak` beside your session list used to be
  refreshed on every single field write — so a build that dropped or emptied
  your sessions had copied the damage into the backup within seconds, and the
  backup was inert against exactly the "an upgrade killed my agents" case it
  existed for. It is now written once per launch, from the file as it was found,
  and never refreshed while the app runs. It is also cheaper: a read, a parse
  and two disk syncs once per launch instead of on every field write as agents
  work.

- **A peer DM claim that fails on the wire now says so.** Mail is pulled from a
  peer by a claim that removes the messages from the far box's store before it
  answers, so a crash or a dropped connection mid-answer loses the batch — and
  the receiving end used to discard the error without a word, while the sender
  had already seen its send succeed. A failed claim now shows a line on the IPC
  log against that peer, rate-limited to once a minute so a peer that is down
  does not bury the log.

- **`task start` no longer says a seat holds a ticket that reached nobody.**
  Dispatching to a role with no live seat records the miss on the ticket. A
  later `start` reports that no live seat holds it and points at `assign`,
  instead of naming the role as a holder and offering to re-send a spec that was
  never sent.

- **`task start`, `task park` and `task respec` no longer hand back an `assign`
  command that bounces.** Each suggested the ticket's recorded role or, failing
  that, its assignee — but a ticket addressed to a seat NAME carries no role, so
  the suggestion named a seat that had since died, and a role key removed from
  the team since the ticket was filed named a role that no longer exists.
  `assign` refused both. Each of those replies now names a target only when
  `assign` would accept it, and otherwise says `<role|name>` rather than
  pointing at a command that cannot work.

- **The workbench Files tree now shows each file's size**, right-aligned on its
  row, with the last-modified date in the row's tooltip. A file whose size
  cannot be read shows nothing rather than `0 B`, so an unreadable file and a
  genuinely empty one stay tellable apart. Folders show neither.

## 5.23.0 — 2026-09-02

- **A command an agent runs in a workbench terminal can no longer lose its first
  character and run as something else.** Under load, a command sent to a drawer
  terminal could arrive with its leading byte missing — `echo a; echo b` reaching
  the shell as `cho a; echo b` — and the truncated remainder still ran, so a
  *different* command executed and reported its result. Measured at 32 concurrent
  shells, 16 of 320 commands were corrupted this way. Clodex interrupts the
  shell's current line before typing the command, and the loss happened whenever
  it typed into a shell that had not yet acknowledged that interrupt; it now
  re-sends the interrupt to draw out the acknowledgement rather than typing
  blind. Same load, after: 0 of 320.

- **What a ticket's code reviews cost is now recorded, and survives the reviewer
  being cleaned up.** Reviewer seats are discarded the moment they report a
  verdict, and the record discarded with them was the only thing linking a review
  to the money it spent — the spend itself was kept, but with nothing on it
  naming the ticket, the round or the reviewer, so it could not be added up. Each
  review round now appends a line to `REVIEW-COST.jsonl` in the ticket's own task
  directory as the review round ends, carrying that round's cost, tokens, cached
  fraction, verdict and must-fix count — including a round that ends without a
  verdict at all, because the lead rejected, accepted or retired it by hand.
  Rounds accumulate rather than overwrite, and a round whose cost genuinely could
  not be read is written as unknown rather than as zero, so an expensive review
  can never be mistaken for a free one.
  Applies to reviews from here on; past reviews cannot be reconstructed.

- **Agents are no longer told a message was swallowed by a seat that plainly
  read it.** The "your message was written into its terminal 90s ago and it has
  not started a turn since" notice fired whenever Clodex had not *observed* the
  receiving seat start a turn — which is not the same as the seat not having
  read the message, because that signal can arrive after the CLI has already
  recorded the turn. Seats that had read a message and replied at length were
  reported anyway, increasingly often. The check now looks at the receiving
  seat's own transcript before reporting, and stays quiet if the seat
  demonstrably consumed input after the message was written. A seat that really
  did swallow one is reported exactly as before, and so is a seat whose
  transcript cannot be read — the check can only ever withdraw a report, never
  invent one. This mattered beyond noise: the notice tells the sender to resend
  with `urgent`, which lands immediately into a seat that may be mid-turn, where
  concurrent writes overwrite one another's unsubmitted text.

## 5.22.0 — 2026-09-02

- **Agents are told their context is heavy at 175,000 tokens, and you can now
  change that.** The threshold had been raised to 200,000 so that seats spawned
  for a single ticket would not be nudged mid-task — but those seats are never
  nudged at any threshold, by a separate rule, so the raise only pushed
  long-running sessions deeper before they were told anything. The nudge now
  arrives 25,000 tokens earlier, and the sterner second warning sits at 225,000.
  Both numbers are editable in Settings ▸ Traffic optimization and persist across
  restarts. Models can also be given thresholds of their own, which is
  groundwork: none differs today.

- **Bundled wirescope updated to v0.6.58, which retires the compact-cache
  strip.** The proxy used to drop the cache marker from a compaction request
  when it judged the session cold, on the theory that re-caching a summary you
  will not reuse is waste. Measured over 14 days it lost money: the judgement
  was wrong 60 times out of 87, and each wrong call re-sent about 175k tokens
  of history at full price instead of a tenth of it — a net loss of roughly $42.
  The cause is structural rather than a threshold worth tuning, so the strip is
  now off in code and the environment variable that enabled it is ignored.
  Clodex no longer sets that variable. **A proxy already running keeps the old
  behaviour until Clodex is restarted.**

- **A typed message is no longer labelled as dictated.** Clodex tells the
  receiving agent when a message came out of a microphone, so it can read a
  garbled word for intent instead of taking it literally. That marker is armed
  just before the Enter that submits the dictated text — but if the submit then
  stood down (a permission dialog opened, the composer no longer held the
  draft, or you started typing), the marker was left armed and the next message
  you typed inherited it. The agent was then told your carefully typed text
  might be a mis-transcription. The marker is now withdrawn on every path that
  abandons a submit; its expiry is only a backstop for a withdrawal that never
  reached the proxy.

- **Cost reporting corrected for Fable 5.1 and Sonnet 5.** v5.21.0 updated the
  bundled wirescope table, but Clodex's own pricing is a port of it rather than
  a copy, so the two corrections never reached the numbers you see. Fable 5.1
  cached reads were costed 4x over (its read rate is a quarter of Fable 5's,
  and 5.1 traffic was being priced by the Fable 5 row), and every Sonnet 5
  receipt was costed 1.5x over from 2026-09-01 by a rate rise that was
  announced and then withdrawn. Both are now right; nothing else repriced.

## 5.21.0 — 2026-09-02

- **Bundled wirescope updated to v0.6.57**, which corrects two prices in its own
  table. Fable 5.1 breaks the cached-read multiplier every other model follows,
  so its reads were being costed at four times the real rate; and a rate rise
  for Sonnet 5 that was announced, dated and then withdrawn had been left in
  place, overstating every Sonnet 5 receipt by half again. Both are estimation
  only — nobody was charged anything, but the cost figures Clodex showed for
  those models were wrong. It also reads usage off a non-streaming response,
  which previously went uncounted.

- **A dictated message ending in the trigger phrase is sent again.** On the tap
  path the trigger key stopped the recorder but submitted nothing, so a spoken
  phrase was erased and the message left sitting in the composer. The CLI's own
  auto-submit cannot cover it: that submit is disabled the moment we erase the
  trigger phrase out of the draft, which we must do or the phrase ships inside
  the message. Clodex now sends the Enter itself, once the CLI has finished
  transcribing — and stands down if a permission dialog opened while it waited,
  if the composer no longer holds the draft, or if you start typing while it
  waits, which leaves the message one Enter from sent rather than submitting a
  correction mid-sentence. A transcription that never finishes sends after eight
  seconds rather than stranding the message.

- **A voice tap no longer disappears when the composer read fails.** The external
  ensure-on tap — the Voice Control wake word and `scripts/clodex-voice-tap.js`
  — read the composer through a call that could throw, and on the immediate path
  that throw escaped into the renderer's tap handler unguarded: the tap was lost
  and every check after it was skipped, silently. It now declines the way the
  deferred path already did, and says so in the console. A failure to write the
  key itself is still reported, not swallowed.

- **Clodex can see the recorder again — every voice gate that reads it has been
  answering "not recording" while the mic was live.** The check looked for the
  CLI's indicator with no space between the dot and `REC`, but the CLI paints
  `⏺ REC · tap to send`, with a space. Nothing matched, ever. The voice popover
  reported "Not recording" during a real recording, the automatic re-arm read the
  mic as dark, and the click-to-stop declined. The check now matches what the CLI
  actually paints, and it still ignores ordinary tool output that merely starts
  with those letters, so a lit reading means a lit recorder.

- **"Cannot read the screen" now says WHY.** The voice popover's unreadable
  reading covered three different situations with one sentence: a full-screen
  program legitimately covering the composer, and two separate ways the screen
  read can break. The first is normal and clears itself; the other two mean the
  feature is dead until you restart the session, and there was no way to tell
  which one you had. The reading now carries the cause in its tooltip, and the
  scripted voice tap — which fails at the same read, writing nothing and saying
  nothing — logs the cause to the console instead of declining silently. What
  Clodex will and will not write is unchanged.

- **Hands-free voice submit now ends the recording as it sends, instead of
  leaving the mic lit.** When you finish a spoken message with the submit
  phrase, Clodex sends it with your push-to-talk key rather than a plain Enter.
  The CLI treats that key as send-and-stop in one go, so the recording
  indicator goes out immediately. Enter alone never stopped it — the mic stayed
  lit for the rest of its 15-second silence timeout, and the follow-up tap that
  was supposed to clear it read the screen too late and usually declined,
  silently. Typing the phrase rather than speaking it still submits with Enter:
  with the mic dark that key would switch it ON, which is the one thing this
  must never do.

- **Truncated previews now end in `…`, so a cut line stops reading as a whole
  one.** `[agent:remind list]`, `[agent:memory list]`, the memory index and
  `notify-user`'s notification all shorten a long body to fit their column, and
  they used to cut it with no mark at all. A reminder whose body named a file
  showed up as a row ending at a directory — a fragment that still read as a
  complete, sensible instruction, so there was nothing to tell you the rest had
  been cut. The mark is spent inside each readout's width rather than added on
  top, so nothing got wider.

- **`scripts/release.sh --quiet` prints milestones and nothing else.** A release
  run through an agent's monitor sent back every line the script printed as a
  separate message — the notes preview alone, a changelog you had just written,
  came back as fourteen of them. With `--quiet` you get the version and tag, the
  DMG, the push, the release URL and the image result; the electron and renderer
  smokes, the build, the prune and the publish go to a log file whose path is
  printed at the start and again on any failure. The log sits outside `dist/`, so
  it survives the build step that empties it and is still there to read when the
  build is what broke. A non-empty `CI` turns it on by itself.

## 5.20.0 — 2026-09-01 — Talking to your agents

- **Moving the microphone now stops the recorder it moved away from.** Saying
  `select` while a seat was recording switched you to the named seat but left
  the old one listening in the window you had just left — up to about fifteen
  seconds of the room going to the CLI before it timed out on its own, with
  nothing on screen to tell you. The seat that loses the microphone is now
  stopped as it loses it. It cannot always manage it: a seat with un-sent
  text already in its composer keeps recording, because the key that stops the
  recorder also sends whatever is sitting there, and sending a half-written
  message to an agent you just walked away from is the worse of the two. That
  one still runs out on the CLI's own timeout.

- **Only the seat you are working with speaks its replies.** With spoken
  replies on, every agent finishing a turn narrated it, so a few background
  agents ending near each other produced a chorus — and since a new reply cuts
  off the one playing rather than waiting behind it, you heard the first few
  words of several and none of them whole. Now only the seat holding the
  microphone speaks, falling back to the seat you are looking at when no seat
  holds it; when neither is set, nothing speaks.

- **The spoken tap now works whatever voice mode you left the CLI in.** In
  `hold` it used to start a recording that stopped itself before you could
  speak, so you had to say `mode tap` first and tap again — two phrases, and no
  way to see from across the room which mode you were in. The tap sets the mode
  itself now and waits for the CLI to notice before sending the key. It does not
  put the mode back afterwards: `mode hold` is still how you stand it down.

- **`clodex-voice-tap` now takes named actions, not just a seat.**
  `clodex-voice-tap.js select <seat>` switches to that seat — always bringing
  its workspace window to the front, including when Clodex is already the app
  you are looking at and the seat lives in another workspace window — and then
  opens the microphone on it, so a spoken phrase can move you to an agent you
  cannot currently see instead of dictating into whichever tab happened to be
  open.
  `clodex-voice-tap.js mode tap|hold` switches the CLI's push-to-talk mode for
  the box, which previously meant editing settings by hand.
  `clodex-voice-tap.js speech on|off` turns spoken replies on or off
  for the box, so you can ask for narration from across the room instead of
  walking to the voice popover — always explicit, never a toggle, so repeating
  it is safe when you cannot see the current state. A name that matches no live
  seat — or an empty one, which is what an unset variable in a shortcut looks
  like — does nothing at all rather than falling back to the seat you were on.
  Existing shortcuts are unaffected: `clodex-voice-tap.js` and
  `clodex-voice-tap.js <seat>` behave exactly as before, including for a seat
  named `tap`, `select`, `mode` or `speech`.

- **The voice-mode picker works with no agent running.** Both places you can
  set the mode — the Voice row in Settings and the 🎤 button on the session bar
  — used to change it by typing `/voice <mode>` into one of your Claude
  sessions, so with none running they refused: the row was greyed out and the
  popover's rows could not be picked, on a setting that is box-wide and lives in
  a file you can write with nothing open at all. They now write that file
  directly, like `clodex-voice-tap mode` already did. Three things follow. The
  picker works with zero sessions open. A pick made while an agent is mid-turn
  applies immediately, instead of waiting for it to be between turns. And
  nothing is typed into your agents any more — choosing a mode used to leave a
  `/voice` command sitting in whichever session Clodex picked. Clodex no longer
  checks what the CLI checks before recording — an account that can stream
  voice, a recording tool, microphone permission — so a mode can now be stored
  on a box that cannot record; the CLI still checks all of it when recording
  actually starts, and says so then.

- **The microphone opens only when Clodex is in front.** With Clodex in the
  background — a browser over it, a video playing — an agent finishing a turn
  re-armed the recorder, and the audio in the room was transcribed into its
  composer as several turns of nonsense the agent then acted on. Nothing arms
  the recorder now unless Clodex is the frontmost application. There is no
  exception and no setting: a "listen from the background" switch is the same
  hole behind a checkbox. An external `clodex-voice-tap` still works with
  another app in front — it brings Clodex forward first and then listens,
  since naming a seat out loud is the act that makes listening intended.

- **Your speech goes to exactly one agent.** Dictating to one session while a
  different one — in a different workspace window — finished a turn left both
  recorders live, and the words went into both composers. If the phrase you
  spoke happened to end in your submit trigger, the background agent was
  *sent* a turn you never addressed to it, and acted on it. The microphone now
  has a single target box-wide: the seat you are looking at, or the one an
  external `clodex-voice-tap <name>` names. An agent finishing a turn can
  re-arm the recorder only if it already holds the microphone, so it can never
  take it from the seat you are talking to.

- **Spoken replies no longer talk into their own microphone.** With both
  "speak the final reply aloud" and the tap-mode re-arm switched on, the two
  fired on the same turn-end edge — so the recorder came back to life just as
  the narration started, and the reply Clodex was reading out was transcribed
  straight back into the composer. The re-arm now waits for the narration to
  finish before it presses the push-to-talk key. Tapping the microphone
  yourself mid-narration still stops the speech, and the re-arm stays out of
  the way afterwards rather than stopping the recording you just started. With
  speech switched off nothing changed at all.
- **Speech speed is yours to pick, and long replies are read to the end.**
  `say`'s default 175 wpm dragged; the new default is 210, with 150/175/240
  also offered. The point at which a reply is cut short doubled to 700
  characters, so a real answer is read out rather than a sentence or two of it.
- **The speech settings are in Settings now**, under Voice — the same
  checkbox, voice and speed the &#127908; button in the session bar carries,
  reading and writing the same values rather than a second copy.

- **See whether Clodex can actually tell the recorder is running — and stop it
  with a click.** The `⏺REC` on screen is painted by the Claude CLI, not by
  Clodex, so it says nothing about whether Clodex itself can see it; every voice
  gate depends on Clodex reading that indicator off the screen, and when the
  read fails nothing tells you. The voice popover now shows Clodex's own
  reading, from the same check the gates use rather than a second opinion: it
  distinguishes recording, the CLI's brief processing window, and — the one that
  was invisible before — "cannot read the screen", which quietly blocks the
  automatic re-arm. Clicking it while recording stops the recorder; in any other
  state it declines and writes nothing, since a keystroke sent then would arm a
  microphone you just asked to switch off.

- **Hear the reply from across the room.** Clodex can now read the agent's final
  reply aloud when a turn ends. Off by default; turn it on in the voice popover
  on the session bar, where the dictation mode already lives. **The speech is
  synthesized locally by macOS `say` — no audio and no text leaves the machine**,
  unlike dictation, which streams your microphone upstream to be transcribed.
  Only the final reply is spoken: never tool output, never a diff, never the
  intermediate chatter between tool calls. Code blocks, file paths, URLs, tables
  and markdown syntax are stripped before anything is spoken (a path read out
  character by character is unbearable), and a long reply is cut at a sentence
  end rather than narrated for minutes. The default voice is Daniel (en_GB),
  picked for being the clearest at a distance; any other installed voice can be
  chosen from the same popover, and voices you have not installed fall back to
  the system default rather than failing. It will not start talking while your
  microphone is live, and if you tap the mic while it is talking it stops
  immediately so you are not spoken over.

- **Start dictating from an outside script, without the keystroke going to the
  wrong app.** macOS Voice Control can already tap the recorder by pressing
  space, but a keystroke lands wherever the frontmost window happens to be, so
  the space went into someone else's document whenever Clodex was in the
  background. `scripts/clodex-voice-tap.js` asks Clodex directly instead: run it
  from a Voice Control command (via a shortcut), and it reaches the seat you are
  looking at whatever has focus. Pass a seat name to aim it somewhere else. It
  only ever turns recording ON — asking twice is harmless — and it declines
  rather than risk interrupting: if the recorder is already running, if there is
  a draft in the composer, if a permission dialog is open, or if it cannot read
  the seat's screen to tell, it writes nothing. It talks over Clodex's existing
  local socket, so it needs no new setting and stays reachable only by you.

- **A message from another agent no longer cuts you off while you are
  dictating.** Clodex holds an incoming message back while you are typing,
  because delivering one clears whatever is half-written in the composer. That
  protection never covered SPEAKING: dictated words are transcribed by the CLI
  straight into its own composer without passing through Clodex, so a seat you
  were talking into looked completely idle, and a message arriving mid-sentence
  truncated it mid-word. Clodex now also waits while the CLI's recording
  indicator is lit, on whichever seat is in front of you — whether or not
  hands-free submit is switched on. The existing five-minute cap still applies,
  so a recorder that gets stuck lit cannot hold your messages indefinitely.

- **And it no longer cuts you off while you are re-reading what you dictated.**
  The recording indicator goes out the moment you stop talking, which is exactly
  when you start reading the transcription back before sending it — so the
  protection above expired seconds into the window you were most exposed in. A
  message arriving while a long dictated draft sat in the composer still ate it.
  Clodex now recognises a dictated draft that is still sitting unsent and holds
  the message back the same way it already does for a draft you TYPED: the
  message waits on disk and arrives with your next turn, so nothing is delayed
  once you send. It releases as soon as the composer is empty or Clodex stops
  being able to see it, and the same five-minute cap bounds it regardless.

- **The microphone comes back on its own after a hands-free submit.** When the
  model answered quickly, the CLI left its recorder running after Clodex sent
  your message, and Clodex would not re-arm the microphone while it looked like
  you were still talking. You had to tap the key by hand. Clodex
  now stops that leftover recorder itself, immediately after sending, which is
  safe precisely there: you have just finished saying the trigger phrase, so
  there is nothing left to cut off. The usual re-arm then taps it back.

- **Fixed a case that could leave the microphone permanently stuck.** For about
  half a second after a recording stops, the CLI shows `Voice: processing…`
  while it finishes transcribing. Clodex read that as "not recording" and could
  tap the microphone key in that window — and in that state the key is not
  swallowed, so it landed in your input as a stray character. Your composer was
  then no longer empty, which is the one thing that stops the microphone being
  re-armed: it never came back until you cleared the stray character by hand.
  That state now blocks the re-arm.

- **Hands-free submit now fires while tap recording is still on.** It used to
  wait for you to untap before sending, which defeats the point of hands-free:
  Clodex waits for the composer to go quiet before submitting, and the audio
  level meter the CLI animates while the microphone is live counted as activity,
  so the wait never ended. It now watches what you have actually dictated rather
  than every repaint of the screen. The wait itself is unchanged — a phrase that
  lands mid-sentence still waits for you to finish talking.

- **A spoken message now tells the agent it was spoken.** Speech-to-text does
  not always produce what you said — a dictated "over and out" arrived once as
  "call where not" — and the agent reading it had no way to tell, so it took the
  garbled words literally. A hands-free submit now carries a marker saying the
  text was transcribed, so the agent reads for intent and asks when a word does
  not fit instead of guessing. The marker is attached only when Clodex actually
  saw you dictating for THIS message: a typed message that happens to end in the
  trigger phrase is not marked, and neither is one you type while the recorder
  happens to be listening. It needs traffic optimization on, expires in seconds,
  and never enters the conversation history.

- **Hands-free submit no longer re-sends what you already said.** With macOS
  dictation, the second and every later submit in one dictation session sent the
  whole session over again — your first sentence, its trigger word still in it,
  with the new sentence tacked on the end. macOS keeps its own record of
  everything dictated since you started and hands it back in full each time, and
  Clodex was reading that record rather than just the new words. It now keeps
  track of what it has already sent and submits only what you have said since.
  If dictation goes back and rewrites something it transcribed earlier, Clodex
  stops submitting rather than risk sending a sentence twice; leave it idle
  for a minute or two to start fresh. If you ever do see it resend something
  you already sent, and it did NOT follow a long pause, that is worth
  reporting — it means the tracking was dropped by something other than the
  idle timer.

- **Dictation can now submit for you when you say a phrase.** The Claude CLI
  only auto-submits when the last chunk of transcribed speech runs to three
  words or more, so trailing off at the end of a thought leaves the whole
  sentence sitting in the composer waiting for a keypress — which rather defeats
  talking to it. Preferences ▸ Voice input has a new **Hands-free submit**
  switch: end what you are saying with a phrase (`over and out` by default,
  editable) and Clodex erases the phrase and presses Enter. It matches at the end
  of what you have dictated, ignoring case and whatever punctuation dictation
  decided to add, so "Over and out." works as well as the bare words. Off by
  default. It does not care how the words reached the composer — the CLI's own
  voice mode and your own typing both count, so it works in the local-only setup
  where the CLI reports no voice mode at all. macOS dictation needs the second
  switch below as well, for the reason described there. The flip side is that a
  line you type by hand ending in the phrase submits too, which is why the
  default is three words you would never end a sentence with.
  Long drafts work too: the phrase is found even once what you have said
  has wrapped onto further lines, which is the case the feature is really for.
  Curly quotes and long dashes are folded to their plain forms on both sides, so
  a phrase like `that's it` still fires when dictation spells it with a
  typographic apostrophe.
  Only the session you are looking at listens, since that is the only one your
  dictation reaches. It will not fire while a session is asking permission for something,
  because Enter would answer that dialog; a phrase spoken while one is open is
  dropped rather than sent after it clears. Claude sessions on this machine.
- **…and it now works with macOS dictation, which used to need a keypress.**
  With the switch above on, hands-free submit still did nothing under macOS
  on-device dictation until you clicked or pressed a key — and the reason turned
  out to be worth the extra switch. Dictation does not hand your words to the
  session as you speak: it holds them, underlined and uncommitted, and only
  releases them when you touch the machine. So there was nothing in the session
  for the feature above to read, however long you waited. The words are on
  screen the whole time, though, so a second switch —
  **Also submit while macOS dictation is still holding the words** — reads them
  where they actually are and commits them for you once they end with your
  phrase, at which point the switch above takes over as usual. It needs the
  first box ticked and is off on its own, because it is the more forward of the
  two: it acts on a transcript you have not accepted yet, so if dictation drops
  your phrase into the middle of a sentence it will submit early, and there is
  no undo. Nothing else changes — it still stays silent while a session is
  asking permission, still only listens to the session you are looking at.
- **Tap mode can now re-arm itself when an agent finishes its turn.** In the
  CLI's **tap** voice mode the recorder goes deaf while the agent is working:
  the microphone is still on and the cursor still flickers when you speak, but
  nothing is inserted, and only a keypress starts it up again. So dictating
  across a back-and-forth meant walking over and tapping after every answer,
  which is the whole thing hands-free submit was supposed to fix. A third
  switch — **Re-arm tap mode when a session finishes its turn** — presses the
  push-to-talk key for you once the agent has finished and the screen has
  stopped repainting, so you can keep talking from wherever you are. It presses the key you actually have bound to
  push-to-talk, not always a space, and if you have bound it to a key
  combination rather than a single character it does nothing rather than type
  something into your composer. It also stays out of the way whenever a
  character would land somewhere it should not: nothing is pressed if you have
  started typing in the box yourself, if a full-screen program is on the screen,
  or if the session is asking permission for something — that last one matters
  more here than anywhere else, because a session waiting on a dialog is idle,
  which is exactly when this would otherwise fire, and the keypress would answer
  the dialog. Needs the CLI's voice mode set to tap and hands-free submit
  ticked; off by default, and box-wide like the rest of the voice settings.
  It now also checks whether the microphone is still live before pressing
  anything. The CLI's recorder stops listening on its own after about fifteen
  seconds of quiet, and the keypress only restarts it once that has happened —
  press it while the recorder is still going and it STOPS it instead. So an
  answer arriving while you were still mid-sentence used to cut you off. Clodex
  now reads the CLI's own red `REC` indicator off the screen and stays its hand
  while it is showing; if it cannot make out the screen at all it also does
  nothing, on the grounds that a re-arm you have to do yourself is a smaller
  annoyance than one that cuts you off mid-word.

- **A ticket seat now starts in a worktree whose dependencies resolve.** A git
  worktree has no `node_modules` and nothing installs one, so a hand dispatched
  to a ticket branch found every `require()` of a dependency and
  `npm run build:web` failing — and only learned the tree was usable when the
  suite ran, which is after it had finished working. The loop already planted a
  symlink to the main checkout's tree at suite time; that step now runs at spawn
  too, so the seat has it from its first command. If the link cannot be made —
  a checkout that has never had `npm install` run in it — the seat is spawned
  anyway and the dispatch reply says so, since a hand without dependencies can
  still read, write and commit. A team whose root is not a node project at all
  is left alone: no link is attempted and no `npm install` advice is given.

## 5.19.0 — 2026-08-30

- **A preserved ticket-suite dump now tells you when the branch moved out from
  under the run.** The `# head:` line records HEAD as it was when the run was
  queued, read before the run starts — but the suite then waits for a box-wide
  lock, so on a contended run the tree can move before measurement begins and
  that sha may not be the one the suite saw. The dump now carries a `# moved:`
  line giving both commits, HEAD at queue time and HEAD at finish, and saying
  that the lock wait sits between them; it appears only when the two differ. The
  dump also gained a `# start:` line, so the existing `# when:` has something to
  be a span against, matching the header the test digest already writes.

- **Accepting a ticket whose merge was still queued no longer leaves it
  advertising `(merge waiting: suite-in-flight)` for good.** When a merge finds
  the test-suite lock held it waits and retries, and marks the row so the wait
  is visible rather than invisible. If you landed the branch yourself and
  accepted the ticket during that wait, the mark was only ever taken off when
  the retry next woke — up to ten minutes later — and quitting or crashing
  Clodex in between froze it on the row permanently, since nothing rechecks the
  mark at startup. The accept now clears it as it closes the ticket out, on
  every board that shows it, and a merge attempt that was already underway when
  you accepted no longer writes the mark back afterwards — it re-checks the
  ticket before marking, so your accept is the last word. Accepts that leave the
  merge genuinely owed — the branch has not landed, or the check could not run —
  still keep the mark, because there a retry may yet land it.

- **A ticket released from the backlog now tells its seat that the "do not
  start" line in its own spec is spent.** A backlog ticket's spec is written
  when it is FILED, so it routinely carries its own gate — "do not start until
  the operator says go". When the go arrives in chat and you run `task
  assign`, that body was delivered word for word, so the dispatch told the
  agent to start and the spec told it to wait. Agents that stopped to ask cost
  a round-trip each; the quiet failure is the one that reads the gate as still
  live and sits on work you have already released. The dispatch now carries an
  extra line whenever the ticket had no assignee until that moment, and it is
  deliberately narrow: it settles only whether to BEGIN, leaves every other
  caveat and scope fence in the spec standing, and tells the agent to report
  rather than assume if the spec gates on some specific condition it cannot
  confirm. Nothing parses your prose — the signal is the board's own state, so
  the wording you file a gate in does not matter.

- **A preserved test-failure dump now names the commit its run STARTED at.**
  Both writers — the `run-tests` digest and the ticket loop's own per-round dump
  — read `git HEAD` while writing the file, which is one whole suite after the
  run began, so a commit landing mid-run was reported as the commit that had
  been measured. The mislabel was not the damage: "my fix is committed and the
  suite still reds at MY sha" reads as conclusive, and the obvious response is
  to edit work that was already correct. It cost a real debugging round. Both
  now capture HEAD before the suite starts, and the digest's dump carries a
  `# start:` line beside its `# when:` so a stale run is legible without having
  to already suspect one.

- **`task accept` no longer deletes a branch whose merge was undone.** The
  cleanup asked git whether the branch was an ancestor of master and read a yes
  as "the work landed". Those are not the same question: when the merge loop
  undoes a bad merge it runs `git revert -m 1`, which ADDS a commit rather than
  removing one, so the merge commit stays an ancestor and the check still
  answered yes over work that was no longer on master. Accept then reported a
  clean landing, removed the worktree and deleted the branch — leaving the only
  copy of the change in the reflog. It happened once for real. Accept now
  refuses that teardown on any ticket the loop marked `MERGE FAILED`: it keeps
  the tree and the branch, says which step the loop gave up at and why the
  ancestor answer is not evidence on that step, and tells you what the
  mark actually owes you — which differs by step: confirm master still carries
  the merge where the loop reverted one, confirm someone merged by hand where no
  merge commit came out of the step, and where it merged but was blocked from
  reverting, decide that undo before anything else (master carries that merge by
  construction, so reading it as a landing and then reverting later would strand
  the work in no branch at all). Where the loop's catch-all fired, read the
  escalation first — it says whether a merge was made at all. That accept still
  closes the ticket out, which clears the mark, so once you have checked, a
  second `task accept` takes the ordinary merged path. A branch measurably empty
  against its recorded fork point is exempt — there is no work there to lose.

- **A ticket whose auto-merge FAILED now says so on the board.** When the merge
  loop gives up on a ticket it stamps the failing step, and that stamp means the
  ticket needs the lead by hand — but no board showed it, so the one state that
  requires intervention was reachable only by opening `tickets.json`.
  `[agent:task list]` and the `clodex-team` exec pull now both show
  `!! MERGE FAILED: <step>` on the row, open and recently-closed alike, shaped
  unlike the quieter `(merge waiting: …)` mark so a board scan separates "needs
  me" from "waiting its turn". The **tickets viewer** shows it too, as a red
  badge with a red row edge — its own idiom rather than the text boards'
  suffix, keeping that same separation without the reader parsing the words.
  The mark now also CLEARS when the lead accepts a ticket whose branch landed,
  or one that never had a branch: the canonical recovery is that the lead
  merges by hand and accepts, which used to leave the finished ticket shouting
  `!! MERGE FAILED` from the recently-closed block for the whole 24h window. It
  deliberately survives an accept on a ticket whose branch is still unmerged —
  there the accept's own reply says to merge and accept again, so the mark is
  still true.

- **A ticket whose merge is waiting now says so on the board.** When the loop
  defers an auto-merge because a suite is already running in the root checkout,
  it stamps the ticket — but nothing rendered that stamp, so the lead could only
  reach it by opening `tickets.json` by hand and had to judge by feel whether an
  ACCEPT was fresh enough that the merge was still coming. `[agent:task list]`
  and the `clodex-team` exec pull now both show `(merge waiting: …)` on the row,
  open and recently-closed alike. The **tickets viewer** shows it too, as a dim
  badge that adds no row edge of its own: the merge is coming by itself, so the
  mark states it without pulling the eye the way the failure above does.

- **Accepting a ticket now ends a merge that is still waiting on the suite
  lock.** When the loop defers an auto-merge it retries for up to ten minutes,
  and the board says so — which is an invitation to land the branch by hand and
  accept, and the accept then removes the worktree and deletes the branch. The
  waiting retry knew nothing about that: it only checked the ticket was still
  `done`, which acceptance leaves it at, so it woke up, asked git about a branch
  that no longer existed, and stamped `!! MERGE FAILED: base-is-ancestor` back
  onto the row the accept had just cleared, with an escalation DM about a ticket
  you had already finished with. A pending merge is now dropped, quietly and
  with a log line, as soon as an accept closes the ticket out. An accept that
  does NOT close it out is untouched: those replies say to merge and accept
  again, so the merge is still owed and the retry still lands it.

- **And an accept landing during the merge itself no longer does it either.**
  The same blind spot existed a second time, at the last check before the merge
  runs: that check also read only `state`, which acceptance leaves at `done`, so
  an accept arriving in the sub-second gap between the pre-merge gates and the
  merge command walked into a deleted branch and stamped the same false
  `!! MERGE FAILED` — on a first-run merge, with no deferral or retry involved.
  That check now reads the closed-out mark too, and the log line says which of
  the conditions ended the merge.

- **The team lead prompt no longer tells the lead to merge and clean up by
  hand.** Both steps have been automated for a while: an ACCEPT verdict makes
  the ticket loop merge the branch to master and run a suite behind that merge,
  and `task accept` retires the seat, removes its worktree and deletes the
  branch. The shipped prompt still instructed the lead to do both itself, and a
  lead that obeyed it merged ahead of the loop — which then found the branch
  already in master and escalated, with the post-merge suite silently never run.
  The prompt now says the loop merges on ACCEPT, names the two cases where a
  lead really does still merge (no ticket carries the verdict, or the loop
  escalated at the merge step), and points cleanup at `task accept`. The hand
  prompt's matching sentence was corrected the same way.
- **The team lead prompt no longer tells the lead to merge by hand in the one
  window where the merge is already on its way.** That prompt's `task accept`
  paragraph still ended "merge first, then accept again" — correct for the two
  cases where a lead owns the merge, wrong right after an ACCEPT verdict, where
  the loop has scheduled the merge and a test suite holding the machine-wide
  lock can defer it for minutes. A lead accepting into that window was told to
  hand-merge, which is the failure the entry above removed from the other half
  of the file. It now says to wait for the merge notice there. Two smaller
  corrections in the same pass: accept's cleanup only runs on a tree that is
  clean and readable — a dirty tree, or one already removed by hand, keeps the
  tree, and the prompt now says so and names the second accept that finishes a
  dirty one — and the dispatch self-reminder is now described alongside the
  loop's own stall nudge, so a lead can tell which covers what instead of
  assuming either is the only net.
- **Accept has a third condition the prompt never stated: whose seat it is.**
  Cleanup is gated not only on the branch being merged and the tree being clean,
  but on the seat being one the ticket loop minted. Assign a ticket that carries a
  worktree to a STANDING seat — which an ordinary reassignment does, since a
  worktree pin is never degraded — and acceptance retires nothing and keeps the
  checkout, while the reply says so and neither prompt paragraph explained why.
  It does now — as a TABLE. What acceptance tears down turns on four independent
  facts (branch merged, whose seat, what the tree holds, whether the seat is
  running), and three rounds of describing that in flowing prose each left a new
  claim that was true of one path and false of another. The paragraph is now a
  four-row matrix of seat, worktree and branch, with the reply wording that tells
  a lead which row it got. Two things the prose kept getting wrong are now
  visible per row: on a standing assignee a dirty tree buys no protection at all,
  and no number of repeat accepts will ever clean that tree up, because the gate
  that would do it never opens; and deleting the branch is an ATTEMPT rather than
  an outcome — `git branch -d` refuses while any worktree still has the branch
  checked out, so on the rows that keep the tree without skipping the delete it
  ordinarily fails and the ref survives. The archive on a dirty or unreadable
  tree only runs if the seat is still up (one that already exited is simply left
  alone), and "keeps the tree" no longer reads as "keeps everything" — the dirty
  tree keeps its branch deliberately, so a second accept can find it.

## 5.18.0 — 2026-08-27 — your checkouts, your cost history, and three hostile values

- **Voice input has a switch — in Preferences and on the session bar.** The
  Claude CLI's voice mode — off, tap-to-talk, or hold-to-talk — was reachable
  only by typing `/voice` into a terminal, so nothing on screen said which one
  you were in. There is now a Voice input group in Preferences that shows the
  current mode and switches it. There is also a `🎤` button on the session bar
  of every Claude session, showing the mode it is in and opening the same
  three choices — the dialog states the setting in full, the button answers it
  at a glance. The setting is one per machine either way: every Claude session
  running here shares it, so both places show the same value. Choosing a mode
  sends `/voice` to a live session rather than editing the settings file,
  since a session already running would not notice the edit — pick one
  mid-turn and it is queued until the agent is between turns, and both places
  say so. A `/voice` you type yourself is picked up too: they read the file,
  not what Clodex last sent. Sessions started before a change keep the mode
  they launched with until they restart.

- **`SendFeedback` can now be switched off.** The tool arrived in a recent CLI
  drop and Clodex did not know about it, and a tool Clodex has never heard of
  cannot be disabled at all — unchecking it would have done nothing, except that
  the checklist never offered it. It is now in the list, and denied by default
  for new installs: it costs roughly 4,700 characters of instructions on every
  single request, to draft a feedback report that is queued on your machine and
  goes nowhere without your approval. If you have already customised the default
  deny list, your list wins and this one does not change it — add `SendFeedback`
  from the settings panel if you want it off. (`ListAgents`, mentioned in the
  same breath, has been toggleable since early August.)

- **Teammates of the same role now share the `# Team` block.** That block, in
  every team seat's system prompt, named the seat — "You are seat
  clodex-hand-504…" — and repeated it in a roster invocation on the line below,
  so no two seats could share a byte of it. It now states only the team, root
  and role, making it identical for every seat of a role. This is hygiene, not a
  windfall: the block is about **180 bytes**, and for ordinary ticket seats it is
  the last thing in that channel, so those bytes are the whole of it. Nothing is
  lost — a seat is still told its own name at the top of every session, and again
  after each `/clear` and `/compact`, and the copyable roster command still
  arrives with the roster itself. It only pays when same-role seats run
  concurrently, which for most teams means reviewers.

- **A Codex seat keeps the roster command across a `/clear` or `/compact`.** The
  `# Team` block told every seat that the way to check its team's composition
  would arrive in its context. For a Codex seat that was true only for the first
  conversation: the roster is delivered there as a message, so a context reset
  discarded it, while the block itself is cached and went on promising it. A
  Claude seat never had the problem — its roster is re-issued on every reset. The
  block now carries the command itself, with `<your name>` where the seat name
  goes, so it survives every reset alongside the block. The concrete, ready-to-copy
  version still comes with the roster.

- **A stub pty in a test could SIGKILL every process on the machine.** When a
  session is killed or archived, Clodex asks its pty to exit and then, five
  seconds later, sends SIGKILL as a backstop in case it did not. That backstop
  passed the pty's pid straight to `process.kill` with no check, and
  `process.kill` does not read a non-positive pid as an id: `-1` means *every
  process you are allowed to signal*, and `0` means *your own process group*.
  A test whose fake pty carried `pid: -1` reached that path and killed roughly
  277 processes — Dock, WindowServer, Terminal, browsers, databases — three
  times over, with the empty `catch` swallowing every trace. Both backstops now
  refuse any pid that is not a real one, and log the refusal.

- **Reloading a session lost track of its worktree, and the checkout leaked.**
  A session's worktree provenance is stored on its record, and that record is
  how the app finds the checkout again — but an in-place restart rebuilds the
  record from the spawn arguments, and the worktree was not carried across. A
  ticket seat that reloaded itself therefore came back not knowing where it was
  working: deleting it, or accepting its ticket, then reported success while
  leaving the directory on disk, unmerged commits and all, with nothing in the
  app able to find it. Two related settings were being dropped by the same seam
  and are now carried too — a session exempted from auto-compaction went back to
  compacting after a restart, and a reloaded seat re-delivered a boot digest to
  a conversation that already had one.

- **Reloading a session silently turned keep-warm off.** A perpetual keep-warm
  hold (Always, in the session menu) is stored on the session record, but every
  in-place restart — Restart, an args edit with restart ticked, and
  `[agent:context reload]` — rebuilds that record from the spawn arguments, and
  keep-warm was not among the fields carried across. The setting simply
  vanished, with no toast and no log line, and because a perpetual hold exists
  precisely for a seat nobody is sitting at, nothing ever noticed: the seat took
  no turn, so no re-arm ran. Both keep-warm states now survive a restart, the
  perpetual flag and a timed deadline alike.

- **Accepting a ticket could delete a checkout you were working in.** `task
  accept` retired whatever seat the ticket named — and on a merged branch that
  meant killing it, dropping its record and force-removing its worktree, with no
  check for uncommitted work. A ticket assigned to one of your own standing
  seats (by name, or by reassigning a ticket after its worktree seat died) put
  that seat's checkout on the wrong end of it. Acceptance now only retires seats
  the ticket loop itself spawned, leaves a standing seat and its tree alone, and
  says which of the two it did. It also refuses to remove any tree with
  uncommitted or untracked files, archiving the seat instead and telling you
  where to look — the same downgrade "retire" already made.
- **Finishing a ticket cleanup could leave a session row pointing at a deleted
  folder.** Removing a seat that had already exited removed its worktree but
  kept its session record, so the sidebar showed a row whose checkout was gone
  — and the reply still said the seat was retired and its worktree removed. The
  route there was the one the app itself suggests: when acceptance finds
  uncommitted work it keeps the tree and asks you to accept again once you have
  committed, and by then the seat is no longer running. The row now goes with
  the folder, however the seat ended — except when the folder could not be
  removed, where the row is deliberately kept, since it is the only thing left
  naming a checkout still on disk. That case now tells you the path to remove
  by hand.
- **Rejecting a ticket did not stop the merge it was overriding.** When a
  reviewer returned ACCEPT, the ticket loop queued the merge and then ran its
  safety gates — a git ancestor check, a clean-tree check, a branch check. A
  `task reject` sent in that window reopened the ticket correctly but the merge
  still landed on master, so work the lead had explicitly sent back for another
  round shipped anyway, with nothing on the record saying so. The merge step now
  re-reads the ticket immediately before merging and abandons it if the ticket
  is no longer done, leaving master untouched; the next ACCEPT queues it again.
  A reject sent once the merge itself is already underway still lands — by then
  there is a merge commit to undo, and reverting it stays your call.
- **A crash mid-write could wipe your whole cost history.** `wire-totals.json`
  holds the all-time per-session token and dollar totals behind the cost
  display and every per-ticket rollup, and it is rewritten in full about once a
  second while agents work. It was the one store still written straight over
  itself rather than through Clodex's crash-safe write, so a quit or a power
  loss landing inside that window truncated it — and because a corrupt totals
  file is deliberately tolerated on read, the ledger came back empty with
  nothing said. It is now written to a temp file and renamed into place, so an
  interrupted write leaves the previous totals intact.
- **A peer could run code on your machine by being looked at.** Numbers in a
  peer's session data were written into the sidebar without escaping, and this
  renderer can `require()` — so markup in a peer's HTTP response was not a
  display bug, it was code execution, triggered by attaching a peer session and
  viewing it. The values are now type-checked where they are formatted, which
  also closes the same hole at the other thirty-odd places those formatters are
  used. Only relevant if you connect to peers.
- **"Open in Terminal" ran the session's folder through a shell.** A folder path
  containing shell syntax was executed rather than opened. Paths are agent-
  supplied, and a session that *failed* to start still leaves a row you can
  right-click. No shell is involved now.
- **Two Codex sessions in one folder deleted that folder's `.codex/hooks.json`.**
  Clodex backs the file up while it borrows it and restores it on exit; with two
  sessions the backup was made once, restored by the first to exit, and the
  second then removed your original. Clodex now removes the file only when it
  still contains the config Clodex wrote.

## 5.17.0 — 2026-08-22 — a read-only GitHub verb for agents

- The "ticket merged" note the ticket loop sends the lead no longer claims a
  CHANGELOG entry is owed when the merge already carried one. It now checks what
  the merge actually put on master and says one of three things: the merge
  changed `CHANGELOG.md` so look before adding a second entry, an entry is owed,
  or the check itself did not answer — that last one reported as its own outcome
  rather than quietly folded into either of the others.

- New **GitHub plugin**, off by default. It adds one read-only agent verb,
  `[agent:gh]`, that collapses the six-commands-and-two-wrong-guesses dance an
  agent otherwise does against a repo: `status` (branch vs base, PR, CI and
  review state in one answer), `ci` (the failing checks, with the error lines
  distilled out of tens of thousands of lines of build log), `review`
  (unresolved review threads as a `file:line` worklist), and `pr --dry`, which
  renders the title, description and diffstat of the PR your commits would
  open. It never pushes and never opens a PR — a bare `[agent:gh pr]` declines
  and says why, because opening a pull request is the operator's action. It
  holds no credentials of its own: it shells out to the operator's own
  authenticated `gh` CLI, so `gh auth login` is a prerequisite. Enable it in
  Manage Plugins, then tick its verb in each seat's intent checklist.

- A reviewer seat no longer outlives the review round it was spawned for. A
  reviewer retires itself once it delivers a verdict, but when the lead ended
  the round instead — rejecting a ticket back for rework, or accepting it — the
  seat stayed live in the sidebar still attached to that ticket. If it later
  delivered its verdict, that verdict could land on a LATER round, judging work
  that no longer existed. Both endings now retire the seat, and an escalated
  review whose reviewer is still expected to answer is deliberately left alone.

## 5.16.0 — 2026-08-22

- A command run in an agent's terminal tab can no longer be corrupted by the
  interrupt that clears the line first. Clodex sends ^C before typing, to make
  sure the command lands on an empty prompt, and it then had to decide when the
  shell had finished reacting. It guessed from the output: any bytes arriving,
  followed by a brief pause, counted as the shell being ready. Under load that
  pause elapsed while the interrupt was still in flight, so the command was
  typed onto the line the shell was about to discard — and what survived was a
  truncated command that still ran (`cho: command not found`), which is worse
  than failing outright. Clodex now waits for the shell's own prompt to report
  that the last command exited on an interrupt, and raw output no longer
  releases the command at all. A shell that never reports one still gets its
  command, on the existing one-second backstop: later, not wrong.

- A stalled-ticket alarm now says when the seat stopped on an API error, and
  which error it was. The watchdog could only ever infer a stall from silence —
  a seat that has written nothing and is burning no CPU — so it reported the
  step it was stuck at and left you to open the session and find out why. When
  the seat's own transcript ends on an API error, that is a cause it reported
  itself, and the alarm now quotes it. The error text says which kind it is:
  an overloaded server usually clears on its own, a refusal or an exhausted
  balance will not. Clodex deliberately does not act on this — it tells you and
  stops, because most of these are not the retryable kind, and the automated
  wake a wedged seat already gets is unchanged.

- The cost popover's "By line" breakdown is back, and its percentages are right.
  It splits a session's estimated spend across the main line and each subagent,
  and it was reading its total from a different accounting than the shares it
  divided by that total — a lifetime figure over per-run rows. So the shares
  read lower the longer the app had been running, the "Main line" row went
  missing, and on a session with no subagents at all the whole section
  disappeared. It now reads every figure from one place, and says which run
  that figure covers — an unlabeled total next to the status bar's lifetime one
  was the same confusion in a different spot.

- Handlers can no longer quietly use a feature the browser transport does not
  have. Clodex serves the same UI to the desktop app and to a browser, and the
  object a handler uses to reply to whoever called it is not identical across the
  two — a handler written against the desktop one could call something the
  browser side lacked, throw, and have the failure swallowed. That is what once
  made a fifteen-minute remote deploy report success while streaming none of its
  progress to a browser tab. The two supported methods are now written down in
  one place, and a test fails the build if a handler reaches past them or if the
  browser transport stops providing one.

- The team roster now says when a role carries a setting that does nothing. Team
  files written against an older schema can still hold fields that were retired
  since — `tools` on a role is the one that has actually misled someone, because
  it reads exactly like a permission cap and enforces nothing. Those fields were
  reported only into a log nobody watches, so the roster went on presenting the
  role as if the setting applied. Each affected role now carries a line under its
  own row naming the retired fields, and a role with a clean definition looks
  exactly as it did before. Fields that are retired but still honored for
  backwards compatibility are called out separately, with the replacement to
  write, so that deleting one cannot be mistaken for a harmless cleanup — it
  would change how that role dispatches.

- Every agent now gets the ticket verbs in its own prompt. The `task` grammar —
  how a seat closes the ticket it was dispatched, and how it finds that ticket's
  id — reached seats only through a seeded role brief on disk, while the protocol
  prompt itself documented every other verb. That was fragile in a way nobody
  could see: a seeded file can silently freeze behind the copy Clodex ships, and
  this one did, for three days. During that window the grammar for closing a
  ticket was one stale file away from being unreachable, and the near-miss
  bounce — which lists `task` as a valid verb — would have gone on advertising a
  verb the seat had never been taught. It cost a real seat a confused round over
  how to close its own ticket.
  The prompt now carries the two lines a non-lead seat actually needs: `task done`
  with the three things that got that seat stuck (the report is the body, it is
  required, and a dm carrying the report does *not* close the ticket — it reaches
  the lead looking identical while the ticket stays open), and `task list`, which
  is how a seat finds its id. The lead's dispatch verbs are named with their
  argument shapes only, so a seat does not invent a spelling for them; the full
  protocol stays in the lead's brief.
  Unlike the other verbs, this one cannot be switched off — the ticket verbs are
  not part of the per-seat intent allowlist, so the grammar reaches every seat
  regardless of how narrowly it was scoped.

- A ticket whose automatic checks fail now stays recoverable instead of going
  quiet. When a seat closed a ticket and one of the checks that runs before the
  review failed — nothing committed on the branch, a rebased base, a suite that
  could not be run — Clodex told the lead and stopped there. The ticket was left
  marked done but with nothing in flight: closing it again was refused ("is done,
  not open"), the stall watchdog never looked at it again, and no review ever ran
  on that branch. The only verb that moved it was **reject**, which reopens the
  ticket and counts a rework round — recording a rejection that never happened
  against work nobody had reviewed.
  Such a ticket is now **held** rather than finished, and every message about it
  says who can clear it and how. For a check the branch can satisfy — nothing
  committed, an empty diff — the seat that owns the branch is told directly, as it
  already was for a failing test suite, and closing the ticket again re-runs the
  checks from where they stopped: the ticket is never reopened and no rework round
  is counted. For a check that no amount of re-closing can satisfy, such as a spec
  naming an artifact directory that cannot be resolved, the message says so and
  names what has to change instead of prescribing a retry that would fail
  identically every time. For a check that could not run at all — a busy test
  lock, a runner that would not start — nobody is asked to fix a branch that was
  never at fault.
  The board carries the held check by name, so a ticket stays recoverable even if
  the message announcing it was missed, and the watchdog re-raises it on the usual
  schedule saying an escalation is waiting rather than reporting a stuck step.
  Rejecting a held ticket still works and still means what it says.
  Two follow-on wording fixes: closing a held ticket again no longer announces a
  second "done" for a ticket that was never re-closed — it reads *re-verifying*,
  matching what the seat itself is told. And a seat that closes a ticket a second
  time while its checks are still in flight is now told that they have not
  reported yet — and pointed at the stall alarm that covers a run which died
  partway — rather than getting a bare "is done, not open" that left rejecting
  the ticket as the only obvious move.
  Refusing is still correct: it is what keeps two check runs off one branch.

- Correcting a ticket's spec no longer throws the previous one away. **Respec**
  replaces an open ticket's spec, and until now it recorded only the superseded
  *title* — the previous body was kept nowhere. That mattered because corrections
  are usually written as a delta against the spec the seat is already holding
  ("keep everything above, but also…"), and a seat that restarts is re-sent the
  ticket's current spec and nothing else. So a seat replayed after a correction
  received instructions whose other half no longer existed anywhere: a
  well-formed, complete-looking brief with most of the job missing from it, and no
  sign anything was absent.
  Every superseded body is now kept on the ticket, so a corrected ticket's full
  history is recoverable. And any seat handed a corrected ticket — on a restart, on
  a **reassignment** after a seat died mid-ticket, or on its first dispatch if it
  was corrected before anyone picked it up — is told that the spec was replaced and
  how many times. The one exception is the seat being corrected as it works, which
  is already told directly. The message carries a specific warning with it: work
  already in the tree which the current spec never mentions is more likely to be an
  earlier instruction than stray work, so it is reported rather than deleted.
  Superseded bodies stay out of the message itself and off the board's data feed;
  the ticket list shows the correction count as it already did.

## 5.15.0 — 2026-08-21 — the ticket machinery stops producing wrong results

- Re-dispatching a ticket now keeps the branch it was originally given, instead
  of working out a new name from the ticket's current wording. A ticket's branch
  was re-derived from the first line of its spec every time it was dispatched onto
  a fresh checkout — which happens whenever the previous one is gone, locked or in
  use. So a ticket whose spec had since been edited, or one filed before the
  naming rule last changed, got a *second* branch forked from the current tree,
  while the work the previous seat had committed stayed behind on the first one.
  The ticket then pointed at the new branch, so the branch you went to merge and
  the branch holding the commits were quietly not the same.

- Assigning a ticket by clicking in the tickets viewer now tells the seat where
  the ticket's artifact directory actually is, exactly as typing the assignment
  as an intent already did. The spec's `tasks/…` pointer is usually written
  relative to the project's artifact directory, but an agent resolves a relative
  path against its own working directory — and this repo contains a directory of
  the same name, so the seat found one, read another ticket's files, and got on
  with the job. Both ways of assigning now deliver the same resolved path and
  the same explanation of it, and the two wordings are pinned against each other
  so they cannot drift apart again.

- When Clodex cannot give one of your library files a shipped update, it now
  tells you in the inbox instead of only in a log file nobody opens — but only
  once per withheld update, not on every launch. A library file you have edited
  yourself stops receiving shipped updates, which is the correct behaviour (your
  edit is preserved) and worth knowing about; the previous release reported it
  as a log line on every single launch, and the advice it gave was to delete the
  file, which for a file that is genuinely your own config destroys it. The note
  now leads with the case that applies to most people — you edited it, nothing
  needs doing — and mentions copying your version aside before the destructive
  option. A given withheld update is announced once and then stays quiet until a
  newer shipped version is withheld too. The first launch after this ships will
  produce one note listing every already-stranded file (on a typical install
  that is a single file); that is the backlog being reported, not a new problem.

- A ticket's git branch is now named after what the ticket is actually about.
  The branch takes its readable half from the spec's first line, but that line
  was being read from the ticket's list-summary title, which is cut at 80
  characters — and a dispatch opens with a ~67-character artifact path, so only
  a dozen characters of the actual sentence survived to be slugged. Every one of
  the last eleven tickets filed here was affected: three separate pairs collided
  outright (two `t`, two `the-s`, two `the`) and one lost its readable half
  entirely, so the name distinguished nothing and `git branch --list` was the
  only way to find out what a branch held. The slug now reads the whole first
  line and does its own word-boundary cut at 40 characters, which is what it was
  built to do; those become names like
  `t462-the-two-anchor-slice-unguarded-at-four`. The summary column is
  unchanged, existing branches are untouched, and the artifact path is still
  read off that same line.

- A ticket spec that names its task dir the short way (`tasks/<name>/SPEC.md`)
  now reaches the seat with that path already resolved. The two ends read the
  same string differently: Clodex places it under the project's artifact dir in
  `~/.clodex`, while an agent reading the spec resolves it against its working
  directory — the repo. Where the repo happens to contain a directory of the
  same name, the agent lands in a real but wrong one instead of failing, reads
  stale notes and writes its own there. Seen live: a seat reported its briefing
  missing, worked without it, and journalled into an abandoned copy. The
  dispatch now carries a `TASK DIR:` line with the resolved path and the rule
  behind it, and so does the scope handed to a reviewer — which reads the same
  pointer from the same repo, and so had the same problem. The line also says
  the path names a directory (the pointer usually ends in a file) and that it
  may not exist yet, since reading its absence as "there is no artifact" is the
  step that actually went wrong. Only the seat doing the work is told to create
  it — the reviewer, which cannot write anything, is told the same fact without
  an instruction it could not follow. The stored spec is untouched, so what the
  review sees is still what was written; a path that Clodex itself would refuse
  to write to is simply not named, and the ticket is dispatched either way.

- A library file that stopped receiving shipped updates now says so. Clodex
  seeds `~/.clodex/library` from the shipped defaults and deliberately never
  overwrites a file you have edited — but it decided "edited" from a hash
  mismatch alone, so a copy that had merely fallen behind was frozen just as
  permanently, and silently. One shipped team-role prompt sat 8 days and 20
  revisions stale that way, so every lead seat spawned in that window booted
  missing rules that were already in the release. Such a file is now reported at
  launch, naming it and how to take the shipped version. Your edits are still
  never overwritten: a file whose bytes match no shipped revision is left
  exactly as it is. One content-free repair was added — a file already identical
  to the shipped bytes with a stale stamp has its stamp reconciled, which puts a
  hand-repaired file back on the upgrade path for the next release.

- Accepting a ticket whose branch carries no commits no longer reports it as
  *merged*. The merge check asks whether the branch is an ancestor of master, and
  a branch that never committed is still sitting on its base — which is an
  ancestor — so a ticket closed with nothing committed was accepted with "merged
  into master; seat retired, worktree removed, branch deleted". Nothing had been
  merged. The accept reply now counts the branch first and says "branch X has 0
  commits beyond Y, so NOTHING was merged", matching the wording the review loop
  already uses for the same condition. The cleanup itself is unchanged — an empty
  branch has nothing to lose — and the ticket is no longer *recorded* as merged
  either.

  The count only settles it when it was measured against the branch's recorded
  fork point. Where it could not be — none was recorded, or the recorded commit
  has since been rebased or garbage-collected away — an empty branch and one
  already merged count the same, so accept reports the outcome as unknown rather
  than picking a side, and says which of the two reasons applies. Same for a
  count that cannot be run at all. The team-lead prompt shipped with Clodex
  described acceptance as a two-outcome verb, so a lead could read that unknown
  outcome as "the branch was empty" and record a merge that really happened as
  nothing — the same false report, made by the reader instead of the code. It
  now briefs all four outcomes and says which one actually means empty.

- Review notifications now count must-fixes correctly when a reviewer nests
  their reasoning. A one-item REWORK whose finding was traced through five indented
  sub-bullets was announced as "6 must-fixes", sending the lead hunting five
  findings that did not exist. Items are now counted at the shallowest
  indentation the section itself uses, so sub-bullets belong to the item above
  them while genuine siblings still count separately — measured across the
  recorded verdicts, ten of them had been overcounted, one by eight to one. The
  merge gate itself was never affected: it only ever asked whether the count was
  zero.

- The agent protocol reference now says that *every* body-carrying intent
  captures greedily, and names them. It previously listed only two of the
  thirteen, which implied the rest stopped at the end of their own line — so
  prose written under a reminder, a notify-user or a ticket close was silently
  swallowed into it. The two genuinely line-scoped verbs are named as the
  exceptions they are.
- Closing a ticket nobody had started no longer interrupts a working seat. Closing
  or cancelling a ticket hands the seat that held it its next queued one — but for
  a backlog ticket still filed against a *role*, that seat was resolved to whoever
  currently holds the role: a hand mid-work on something else entirely. Closing an
  unrelated backlog item then pushed that hand its own in-flight spec back, looking
  exactly like a fresh assignment, and a hand that reads a fresh assignment starts
  clean — discarding the work in progress. The hand-off now only fires when the
  closed ticket had actually started, which is the only case where a seat was freed.

- Every such hand-off is now marked `REPLAY`. It always redelivers a spec the seat
  was already sent once, so unmarked it was indistinguishable from new work.

- Dispatching a second ticket to a seat that has not yet started its first one no
  longer loses the first ticket. The second dispatch clears the seat's composer,
  which destroys the unsubmitted copy of the first spec, and it also displaced the
  one watcher that would have noticed — so the seat sat silent on a ticket it had
  never actually been told about, and the only thing that eventually spoke was the
  stall watchdog, reporting it to the lead as a *stalled seat*.

  The displaced ticket is now redelivered instead, marked `REPLAY` so the seat can
  tell it from a fresh assignment. Redeliveries are drained one at a time, and
  never while another unconfirmed write is outstanding — two at once would recreate
  the same collision.

  Each redelivery is a one-shot, and the budget is per *episode* rather than per
  ticket: a ticket re-assigned to the same seat weeks later and displaced again
  gets its own redelivery, instead of an immediate escalation on a budget spent
  long ago. An episode ends as soon as the redelivery is out of harm's way —
  either the seat visibly took it, or it was set aside for the seat's next turn
  because the seat was busy or could not be interrupted, which nothing can
  overwrite. That second case counts
  for the same reason as the first, so a ticket whose repair happened to land
  while its seat was working is not held to the earlier episode's budget forever.
  A seat that has gone silent still escalates rather than being written to a third
  time. A displaced ticket that closed or moved to another seat
  meanwhile is dropped; one whose ticket no longer resolves to any live seat is
  escalated to the lead rather than dropped silently; and one the seat turns out to
  have received after all — its transcript proves it, the activity signal having
  simply arrived ahead of the CLI writing the message down — is dropped rather than
  sent twice.

  Dispatching is unchanged from the lead's side: nothing is refused, and no new
  step is needed.

## 5.14.0 — 2026-08-20 — wirescope through the tunnel, and links that land on the right machine

- Wirescope dashboard links now WORK when you open a peer box's web frontend
  through the ↗ tunnel, rather than merely being suppressed as unreachable (see
  the entry below, which stops them landing on the wrong machine). Opening the
  web view now also forwards that box's wirescope and tells the page where it
  landed, so the link resolves to the box's dashboard through the tunnel.
  Nothing to configure, and nothing to lose: a box with no wirescope — or one
  running a version that predates this — simply has no dashboard link, exactly
  as before, and the web frontend itself opens either way.


- A lead can no longer spawn a duplicate reviewer into the ticket loop's blind
  window. Closing a ticket stamps it for verification, and the loop spawns its
  own reviewer only once the branch's full suite has passed; for that whole run —
  usually a couple of minutes — the ticket looks unreviewed and is not. A bare
  `[agent:team-review]` fired there spawned a second reviewer
  that re-read the whole diff and reported to nobody, because only the loop's
  call carries the ticket id a verdict routes back through. It is now refused,
  naming the tickets in verify and pointing at `[agent:task reject <id>]` for
  the case it gets used for — another round on an already-reviewed ticket. The
  loop's own reviewer is unaffected.


- Viewing a box's Clodex in a browser no longer offers a wirescope link that
  silently lands on the WRONG machine. The dashboard link is built against the
  box's own loopback address, and unless the box publishes a reachable wirescope
  URL the browser resolved it against the VIEWER's machine instead — where a
  local wirescope is usually listening on the very same port, so it opened and
  rendered a foreign session id: confidently wrong rather than visibly broken.
  Boxes installed over ssh never publish that URL, so this was the normal case
  there. Such a link is now suppressed with a short explanation instead of
  opened. Every other link (GitHub, release notes) is unaffected.


- The same wrong-machine failure is now closed for EVERY link, not just the
  wirescope one. An audit found the sandbox "Open in browser →" links — in the
  Sandboxes dialog and on the peer bar — breaking identically: they address a
  box's web UI on the box's own loopback, so clicking one in a browser opened it
  on YOUR machine instead, where another Clodex is often listening on that very
  port. You got a real Clodex, silently the wrong one. Rather than listing ports
  to distrust, the browser frontend now refuses any link addressed to loopback
  (`localhost` / `127.x`) whenever you are not browsing on the box itself, and
  says so instead of opening it. Links that were already correct still work
  untouched: GitHub and release notes, everything you click while browsing on
  the box at `localhost`, and the tunnelled dashboard links the entries above
  just made resolvable — those address a port on YOUR machine and are meant to.

- A stale browser bundle is now caught by the test suite rather than at release
  time. The browser frontend is served from a prebuilt bundle committed in the
  repo; releasing already refused to ship a stale one, but nothing objected in
  between, so a merged-but-unrebuilt renderer change left the sources reading
  fixed and the suite green while a checkout of the main branch — the ssh deploy
  path — served the old code. The suite now rebuilds the bundle in memory and
  compares it byte for byte with the committed one, naming the command to fix
  it. No release could ever have carried the stale bundle; this just moves the
  same 0.3s check to where the mistake is made.


## 5.13.0 — 2026-08-19 — the ticket loop stops losing work to its own machinery

- The suite lock no longer costs a merge or eats a report. Two things shared one
  cause: the lock is box-wide, so a hand verifying its own worktree holds the
  root's lock for a whole run. An accepted ticket whose merge landed in that
  window used to be refused permanently and downgraded to a manual `git merge` —
  it now waits and retries (up to ten times, and never more than ten minutes) and
  merges by itself once the run finishes, while merges for other tickets carry on
  unblocked. Only that one transient refusal retries; a dirty tree, a moved
  branch or a red suite still stops at once, and an exhausted wait escalates with
  the same manual command it always gave. Separately, an agent's suite command
  was capped at two minutes against a suite that now takes ~74 seconds plus up to
  30 seconds of waiting for the lock, so a run that SUCCEEDED could still be
  killed before it could report; the cap is now seven minutes. A command that
  does hit its ceiling now says it timed out and that its work may still be
  running, instead of arriving as an ordinary failure. And when the suite refuses
  to start because another run holds the lock, it no longer prints a pid that has
  already exited — the pid file lags the real holder, and that stale pid was an
  invitation to delete a valid lock and deadlock two runs.

- Clearing a role's unused `cwd` in the team-roles editor no longer leaves an
  unexplained empty box. The field stays visible and uneditable on purpose — the
  role still dispatches `standing`, so a value typed there would be saved and
  never used — but its note used to disappear along with the value, leaving
  nothing saying why the box could not be typed into. It now says the value is
  cleared and that the field stays inert while the role is standing.

- Dispatching a ticket whose spec names no `tasks/…` artifact directory now
  refuses at dispatch instead of at verify. Such a ticket has nowhere for the
  review step to write its diff, so it used to be accepted, worked all the way
  through, and only then rejected — costing a whole round on work that could
  never land. `[agent:task start]` and `[agent:task assign]` refuse it, and so
  does the tickets board, on both of the ways it dispatches: assigning an
  existing ticket, and opening a new one with an assignee already picked. On a
  new ticket the refusal names the fix in the only terms that apply — nothing
  was filed, so there is nothing to `respec` and no ticket id to name.

  Filing a ticket with no assignee is unaffected, since it dispatches nothing,
  as are solo boards with no team. Re-sending a spec still goes through:
  re-assigning a ticket that already owns a worktree is how a respawned or stuck
  seat recovers, and refusing that would strand the recovery.

- Agents are now told their context is heavy at 200k tokens rather than 150k,
  and a seat spawned for a single ticket is never told at all. The old threshold
  was set before ticket work existed and fired in the middle of ordinary tickets;
  a one-ticket seat is retired when it finishes, so compacting costs it the
  context its rework needs and saves nothing it would not get for free anyway.

## 5.12.0 — 2026-08-18 — the team popover, redesigned

- The team popover's Add Role form is now behind a single `+ Add role` button,
  and asks for the name and how tickets reach the role first, with the optional
  details below. It asked for five fields up front before, all of them on screen
  whether or not you were adding anything. Closing it clears what you typed, so
  a half-filled form is never left looking like a role that was saved.

- The stall watchdog moved behind a gear beside the `?` in the team popover's
  title. It is a setting for the whole team rather than part of any role, and it
  was taking up room on a panel you open to look at roles. Its behaviour is
  unchanged — the same field, the same friendly units, the same Set and Clear.

- A role's `cwd` and spawn `template` now appear only when they do something.
  Both are used when a ticket spawns a seat for the role; a standing role's seat
  is one you created yourself, so neither has any effect on it. On a standing
  role they are hidden when empty, and when a value IS stored the field stays
  visible and marked as unused rather than disappearing — the popover always
  saves `cwd`, so a hidden one would have been kept forever with no way to see
  it. A stored `cwd` can be cleared there; a stored `template` shows why it
  cannot be removed from the app in this version, and points at the two things
  that do work — switching the role to spawn or worktree, or editing
  `team.json`. Switching a role between standing and spawn shows or hides the
  fields immediately, before you save, and anything you have typed or cleared
  is kept across the switch.

- The dispatch picker in a role's editor is now three labelled segments instead
  of a dropdown of sentences, and it works from the keyboard: arrow keys move
  between the modes, and what each mode does is on the segment's tooltip rather
  than crammed into its label. The Add Role form keeps a short dropdown, where
  the panel is too narrow for segments.

- Field labels in the team popover sit above their inputs rather than in a
  right-aligned column, so long values get the full width of the panel.

- The team popover now opens on a summary of the team rather than on every
  field of every role at once. Each role is one line — who is filling it, how
  many of them are working, and how its tickets are dispatched — and clicking a
  line opens that role's editor, one at a time. The fields themselves are
  unchanged; they are just no longer all on screen simultaneously, which on a
  four-role team meant scrolling past three editors to reach the fourth. A lead
  pointer that names something Clodex cannot find now says so at the top instead
  of leaving the panel looking ordinary. A lead that is merely stopped is not
  treated as broken — it restarts under its name.

- A team missing its `hand` role is now offered one back, the way a missing
  `reviewer` already was. Removing the hand left a team that reads as complete
  but has nothing to implement the specs its lead writes, with no symptom until
  a ticket has nowhere to land. The offer card says what is currently happening,
  not just what the role would do, and the definition it adds is Clodex's own —
  what you type in the card is never mixed into it. Teams that already have both
  roles see no change.

- Read-only roles are no longer dimmed as a whole. `lead` and `reviewer` are
  operator-owned, and fading their entire row also faded the buttons that still
  work on them — the seat picker on the lead, Remove on the reviewer — so a live
  control looked disabled. Only the locked text is dimmed now.

- A role can now dispatch a one-shot seat that works in the shared checkout.
  The `dispatch` picker in the team popover gained a third option, `spawn`:
  Clodex mints a fresh seat for the ticket, hands it the spec, and that seat is
  done when the ticket is — but without minting a branch or a git worktree for
  it. Until now the only way to get a one-shot hand was `worktree`, which also
  gave it its own branch and checkout, so a team whose project is not a git
  repository could not have ephemeral hands at all. Now it can: the dispatch
  path for a `spawn` ticket makes no git calls at all. The seat is told, in its
  dispatch, that it shares the checkout with everyone else and that committing
  is the lead's call — it has no branch of its own to commit to. Because there
  is no branch, a `spawn` ticket closes when the hand reports: the verify-and-
  review loop that runs on a worktree ticket asks questions about a branch, and
  there is no diff for it to check. Accepting one archives its seat rather than
  deleting it, so its transcript and anything it left uncommitted stay
  recoverable. `lead` and `reviewer` still cannot be given either one-shot
  dispatch.

- A team's roles can now live in different directories. Each role in the team
  popover gained a `cwd` field — a path relative to the team root — so a
  component team can put its lead at the project root while its hands start in
  `api/` and `web/`. Leave it blank and nothing changes: the seat boots at the
  team root as it always has. The path has to name a directory that already
  exists, and Clodex will not create one for you: a seat working in an invented
  empty directory looks exactly like a seat working correctly. Absolute paths
  and anything escaping the team root are refused when you set them — including
  a symlink that points out of the tree — since `team.json` is agent-writable
  and this field decides where a seat's shell opens. Two cases fall back to the
  team root and say so in the spawn reply rather than failing the ticket: the
  directory has since been deleted, or it
  belongs to a nested team of its own (a seat booted there would silently join
  THAT team's board). Worktree tickets are unaffected in how they name their
  tree — the `WORK IN:` line still points at the tree root, with the role's area
  named on a line of its own. The `lead` role does not take a `cwd`: its seat is
  not spawned by the team, so its directory is set when you create the seat.

- The cache-bust panel no longer buries the busts that cost something. An idle
  cache lapse is recorded as a bust like any other, but it rewrote nothing and
  has nothing to show — a `FULL-REWRITE` heading over `0 tok rewritten · 0%` —
  and on a session left idle for a day those rows outnumbered the real ones
  hundreds to one. They now collapse to a single counted line, so the panel's
  headline number means what this session actually paid. A zero-token bust that
  still says WHAT changed is kept: free is not the same as uninformative.

## 5.11.0 — 2026-08-17 — teams stop being fixed

- A team's lead seat can now be chosen from the team popover instead of only by
  hand-editing `team.json`. The lead row shows which seat currently holds the
  role and whether it resolves to anything — a team created from the Teams menu
  names a `<team>-lead` seat that does not exist yet, and that used to read as
  if it were fine. Pick a running seat from the list, type the name of a stopped
  one, or create the seat from the row. Bash sessions are deliberately not
  offered: they have no messaging registry, so a lead pointed at one could never
  be reached. The lead ROLE itself stays built-in and locked, as before.
- A team no longer has to keep its reviewer. The `reviewer` row in the team
  popover gained a Remove button, and a team without one shows an "Add it back"
  row in its place rather than nothing at all. Removing it is not free and the
  confirm says so: tickets on that team escalate to you at the review step
  instead of getting a cold reviewer, which is the working arrangement if you
  would rather review the work yourself. Removal is blocked while a reviewer
  seat is live or a reviewer ticket is open, exactly like any other role.
  Two things stay fixed. Only you can do this — from the app; the
  `[agent:team role-rm]` intent still refuses, so a lead cannot remove its own
  reviewer. And adding it back writes Clodex's own definition of the role, never
  one from a `team.json`, so removing and re-adding cannot be used to swap in a
  more agreeable reviewer. The `lead` role remains non-removable for everyone,
  including you: a team without one fails to load and would read as no team at
  all.

## 5.10.2 — 2026-08-16

- "Keep cache warm — always" stopped keeping the cache warm after roughly eight
  hours of an idle seat, and stayed stopped until the seat took a turn. The
  keep-warm ping replayed the login token captured at the seat's last turn;
  those expire, and the CLI refreshes them only when it takes a turn — so on an
  idle seat, the one case the setting exists for, the token went stale and two
  rejected pings a minute apart switched the hold off for the night. The setting
  itself was never lost, which is why it still read "held always". Clodex now
  reads the current token when it pings, and waits quietly instead of pinging
  when there is no valid one to use.
- Bundled wirescope updated to v0.6.54, which fixes its own version of the same
  failure: a keep-warm hold whose credential-refresh attempts had run out would
  stop pinging while still reporting itself as armed.

## 5.10.1 — 2026-08-15

- A command an agent ran in a seat's terminal could lose its first character on
  a loaded machine, and the truncated remainder still ran — `echo a; echo b`
  arriving as `cho a; echo b`. Before typing, Clodex interrupts whatever is on
  the line and waited for the shell to answer; on a busy box, output from the
  *previous* command could be mistaken for that answer, so the command went out
  before the interrupt had landed and the shell discarded its opening byte.
  Clodex now waits for the shell's own prompt marker, which cannot be produced
  by earlier output. Rare, but it could silently turn one command into a
  different valid one.
- The drawer bar's plan-usage readout is calmer and no longer misreports whose
  budget it is. It was red on a blue bar — hard to read, and an alarm about
  something you cannot act on faster by being startled; severity now reads from
  the words, in the same palette as the rest of the bar. "rate limited" named a
  past event without saying what it meant, and is now "requests being refused".
  It also appeared on Codex seats, where a Claude plan's figure does not belong,
  and a Codex session's poll could blank it for everyone until the next Claude
  poll — the flicker and the misattribution were one bug.
- The plan-usage readout now comes off Clodex's own wire, updating on each
  forwarded turn instead of on a 5s poll of a separate service. It survives a
  restart, so the figure is there at launch rather than blank until the first
  turn, and its countdown keeps ticking while the fleet is idle. Once a window
  has actually reset the readout disappears instead of showing a number for a
  window that no longer exists, and a "requests being refused" warning fades on
  its own — it no longer stays up until the next turn, which after a refusal
  burst may be a long time coming. Codex seats cannot make it appear at all.

## 5.10.0 — 2026-08-15

- Your Claude plan's usage now shows up in the drawer bar — the strip carrying
  the IPC Traffic and Activity tabs — before it bites: the percentage used,
  which window it is (`5h` or `7d`), and how long until it resets. It appears
  only when the API itself starts warning, so a comfortable week looks exactly
  as it does today and the readout showing up at all is the signal. A refused
  request or a recent rate limit reads louder. The figure updates when your
  agents talk to the API rather than on a timer, so a reading that has gone
  quiet is dimmed rather than shown as if it were live. It stays put as you
  switch between IPC Traffic, Activity and the other tabs, and needs a wirescope
  proxy new enough to report it — on an older one the bar looks unchanged.
- The drawer bar's **Export** and **Clear** buttons are now icons, matching the
  ones already next to them. Same actions, hover for the label.
- A team role that names a prompt, template, exec command or append file which
  isn't installed now says so, instead of the seat quietly booting without it.
  A missing role prompt used to be swallowed: the seat came up unbriefed, behaved
  oddly, and nothing anywhere mentioned the file. Now the team's roles popover
  (right-click a team's sidebar header) shows a per-role checklist of what the
  manifest names and the box doesn't have, and every spawn path — `[agent:spawn]`,
  ticket dispatch, the reviewer, a GUI create — reports it once on its own
  channel. Nothing is blocked: the seat still spawns and the warning rides
  alongside. Missing prompts and templates read as warnings (the seat's behaviour
  breaks); an append file the template names but nobody has written yet reads as a
  note, since that's the normal state of a team someone just created. Create
  Team… lands on that popover, so a new team's first screen is the list of files
  it still owes. The exec check covers everything the command actually needs —
  the script it runs, the directory it runs in, and whether the command is
  even well-formed enough to run at all — so a command that would fail on every
  call can't show a tick.

- Teams work on your own projects, and there is now a guide for it —
  `docs/teams.md`, written for someone standing a team up on a codebase that
  isn't Clodex. It covers what `Create Team…` gives you and the handful of
  things only your project can supply: the project-knowledge prompt file, exec
  grants that point at your own scripts, and what happens to the ticket loop
  when a project's tests live somewhere else or don't exist at all (it
  escalates to the lead rather than failing anyone's work).

- A seat template can now write `"cwd": "${TEAM_ROOT}"` and boot in whichever
  team spawns it, instead of hardcoding one project's path. The shipped hand
  template does this, so a new team's seats start in their own repository. The
  old behaviour was a quiet one: copying a working template to a second project
  booted its seats in the FIRST project, while their tickets lived in the
  second — everything looked fine and the work landed in the wrong tree. If the
  token can't be resolved, the spawn is now refused with an explanation rather
  than guessing a directory.

- "Keep warm — Always (until stopped)" now survives an app restart. It used to
  come back only when the agent took its next turn, which on an unattended seat
  meant never: one measured restart left a seat with keep-warm switched on for
  5.5 hours without a single ping, the cache going cold the whole time — the one
  mode that exists for when nobody is watching was the one that quietly stopped.
  Clodex now re-arms those holds at startup on its own. Unchanged: it still only
  pings a cache that is still warm, so a seat whose cache lapsed during a long
  shutdown stays quiet rather than paying to rebuild it, and timed holds (2h,
  4h…) behave exactly as before.

- A seat spawned by an agent no longer steals the keyboard while you are
  typing. Previously a ticket seat or an `[agent:spawn]` appearing mid-sentence
  would jump focus to itself, and the rest of the line you were writing went to
  the new session instead of the one you meant. Agent-spawned sessions now
  appear in the sidebar without taking focus, and a session you create yourself
  still opens focused as before — except while you have a half-typed line open,
  which nothing interrupts.

## 5.9.0 — 2026-08-15

- The internal wire log stops growing forever. `~/.clodex/wire-shadow.jsonl` is
  a forensic record nothing reads back automatically, and with no retention at
  all it had reached 61MB on one machine — around 1.9MB a day. It now keeps
  high-volume traffic for 14 days and prunes what is older, so it settles at a
  steady size instead of climbing. Existing oversized logs start shrinking on
  the next launch; no action needed.

- The rare records in that log — errors, dropped intents, wire failures — are
  now kept indefinitely, in a separate `wire-shadow-diag.jsonl`. Those are the
  entries anyone actually goes looking for after something breaks, and they
  amount to a few megabytes a *year*, so there is no reason to ever age them
  out. Splitting them off is what makes pruning the bulk safe: diagnostics
  already in your existing log are moved across rather than deleted.

- The terminal intent marks no longer light up every sentence that merely
  *mentions* an intent. Agents discuss intents constantly, and a mark on each
  of those lines turned the screen into a mosaic that hid the handful of real
  emissions. A mark now needs the `[agent:…]` to start the line, exactly as
  firing does — so the warning colour is back to meaning what it should: a
  line that was written to fire and didn't.

- An intent mark now highlights the `[agent:…]` itself rather than washing the
  whole terminal row. An intent starts its own line, so most of that row was
  empty terminal getting a background — and on a `[agent:dm …]` the wash ran
  over the message body too. The scrollbar tick is unchanged, so finding an
  intent without scrolling still works exactly as before.

- A task that starts a seat but loses its spec now says so. Starting a ticket
  could mint the worktree, the branch and the seat, record the ticket as
  assigned with its spec attached, and leave the seat holding nothing — it
  would see the team roster, correctly conclude it had no task, and stand by.
  Nothing looked wrong from outside: a live seat, idle, a healthy record, and
  the first sign was a person noticing the silence. Two things kept it quiet.
  A ticket was marked delivered once its spec entered the write queue rather
  than once the seat was actually written to, and a ticket marked delivered is
  never sent again. And the 90-second check built to catch a spec that never
  landed stood down for any turn the seat took — including a turn spent
  reading something else entirely, which is what happens seconds after a seat
  starts. Clodex now marks a spec delivered only once it has really gone out,
  and only counts a turn as proof when the seat's own transcript shows it read
  that spec; anything else leaves the check armed, so the spec is re-sent and
  then escalated to the lead rather than lost in silence.

- Review seats now read a large file in one pass instead of paginating
  through it. A reviewer's whole job is reading the diff it was handed, and
  it was being handed one in 25000-token slices — so it spent turns on
  bookkeeping before it could say anything about the change. Bigger diffs
  were where it got worse, which is backwards. If you have edited your own
  copy of the reviewer template, Clodex leaves it alone on upgrade and it
  keeps the old limit — add `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS` set to
  `60000` to its `env` yourself.

- An intent an agent writes in **bold** or *italics* now fires instead of
  being silently ignored. Agents reach for emphasis when a line matters — a
  review verdict, a handoff — and that was exactly the line that vanished:
  the work was done, the message was written, and nothing was delivered.
  Markdown bullets are untouched, so a list item that merely starts with a
  star still does nothing, and quoted examples stay quoted.

- Custom subagents no longer travel on the seat's command line. Enabling one
  used to spawn the CLI with the whole agent definition — prompt included —
  inline in `--agents`, where anyone running `ps` could read it and where a
  long enough roster would eventually hit the argument-length limit. They now
  install the same way skills do, through a session-only plugin directory
  under `~/.clodex`, so nothing about them is visible in the process list.

  **This changes how the model calls them.** A library subagent is now
  dispatched as `clodex-agents:<name>` rather than `<name>` — the CLI
  namespaces plugin-supplied agents and accepts no short form. Nothing needs
  changing for the model itself, which reads its roster fresh each session,
  but a *skill* of yours that names a subagent explicitly (`subagent_type:
  "test-runner"`) needs the prefixed name. Clodex warns at spawn, naming the
  skill and the form to use, whenever an injected skill calls an agent the
  session cannot reach.

  One trade came with it: `permissionMode`, `initialPrompt`, `hooks` and
  `mcpServers` in an agent's frontmatter are ignored on this path. None of the
  bundled agents uses them; if one of yours does, a spawn now warns rather
  than letting the field quietly do nothing.

- Intents an agent emits are now marked in the terminal, with a tick in the
  scrollbar lane, so you can see at a glance whether one was actually sent
  instead of scrolling back through a wall of prose to look for it. Lines that
  only LOOK like an intent and will silently do nothing — prose ahead of the
  bracket, a mistyped verb — get a differently coloured mark, which is the case
  that used to cost a turn before anyone noticed. Quoted examples (escaped
  `\[agent:…]` or inside a code fence) are deliberately left unmarked.

- The per-session Skills popover shows the skills the session actually has
  again. If a project defines directory-scoped skills (a `.claude/skills`
  folder that only applies under, say, `app/`), those were taking over the
  list — the popover offered skills the session could not use, while some of
  the ones it really had loaded went missing and could not be turned off.
  Scoped skills are still listed, but greyed out and labelled with the
  directory they apply under, so it is clear which ones this session can
  actually toggle.

## 5.8.0 — 2026-08-14 — agents that get themselves unstuck

- The ticket watchdog gained a middle rung: before the lead is alarmed about a
  stalled ticket, a seat that is demonstrably wedged gets one automated wake —
  a single injected line asking it to resume, nothing new. A hand that lost a
  turn to an API error recovers on its own instead of waiting for the lead to
  notice and poke it by hand. The bar for writing into a terminal is high,
  because every injection destroys whatever is sitting unsubmitted in the
  composer: the seat must show no transcript growth and no CPU anywhere in its
  process tree across two consecutive sweeps, be idle, hold no unanswered
  delivery, and have no operator draft open — and all of it is re-checked at the
  last instant before the write, which is cancelled if anything changed. A seat
  gets at most one wake per stall window no matter how many of its tickets are
  stalled, since it has only one composer. If the wake produces no turn within
  90s the lead is alarmed as before, now told that the wake was already tried.
  The lead's first alarm is delayed by at most the wake's grace and confirm
  windows, and never suppressed.

- The watchdog's seat-liveness probe now measures CPU across the seat's whole
  process tree instead of the CLI process alone. A seat inside a long tool call
  (a build, a test run) keeps its CPU in the child while its transcript stays
  flat and its activity reads idle — all three signals pointing the same wrong
  way, so a perfectly healthy seat was classified as wedged. Measured twice on
  one box. This also changes the existing review-step probe, deliberately and in
  the safe direction: a reviewer running a long verify child now reads as
  running rather than wedged, and a genuinely wedged reviewer still alarms.

- `[agent:remind list]` no longer shows a blank preview for a reminder whose
  body was written on the lines following the intent line. The reminder was
  always stored complete and always fired complete — only the listing was
  wrong, so nothing was ever lost. It read as an empty body, which is worse
  than it sounds: a readout that reports present data as absent teaches a rule
  that is not true. The same first-line preview is now shared with the memory
  index and the memory digest, which were not affected but would have been by
  any change to how those bodies are stored.

- The parked-message preview no longer reads "(no preview)" for a message that
  has one. A dm whose body was written on the lines following the intent line
  previewed its empty first line, so the sidebar fell back to the generic
  marker — the message itself was always parked and delivered intact. Same
  first-line preview as the reminder listing above.

- A reminder can now be tied to the ticket it is about, and dies with it. Write
  `[agent:remind for t42 in 40m] check the branch landed` and the reminder is
  cancelled automatically once t42 is cancelled, or accepted in a way that
  actually closes it out — so a check you armed at dispatch cannot fire hours
  later carrying instructions about work that is already finished, describing a
  state that has since moved on. An accept that reports the branch as unmerged
  (or cannot check) keeps the reminder, because it asks you to merge and accept
  again — that is the moment "check the branch landed" is most wanted, not
  least. Reporting a ticket `done` does not cancel it either: a rejection
  reopens the ticket, and the reminder is still wanted through the rework round.
  The binding is explicit — nothing is guessed from the reminder's text, and
  binding to a ticket that does not exist, or that is already closed out and so
  could never release the reminder, is refused outright rather than quietly
  armed.

- A rejection that never reaches its seat now says so. When a ticket is sent
  back for rework, Clodex watches that the seat actually starts a turn on it;
  if the message was swallowed, it redelivers once and then tells you the seat
  was never told — instead of reporting it as a seat that stalled, which is the
  same silence with the wrong cause attached.

- A message to an agent that never reads it now tells you. If a dm is typed
  into a seat and that seat never starts a turn, the sender is told about it
  roughly a minute and a half later, and the event shows up in the IPC log.
  Nothing is re-sent automatically — the resend is yours to make, because only
  you know whether the message is safe to repeat. The wording hedges on
  purpose: when several messages are outstanding at one seat there is no way to
  tell which of them landed, so it says they may not have been seen rather than
  claiming a loss it cannot prove.

- A stalled-ticket alarm now says when the seat may simply never have been
  told. Previously a seat that swallowed its instructions looked exactly like a
  seat stuck on the work, and every reaction that follows from that reading is
  the wrong one.

- The test that guards the suite's own mutex no longer blames the code it is
  testing when the fault is its own. If the harness launched the script and got
  no answer back at all, it used to report that as "the script wrote nothing" —
  an accusation against the file under test, which sent a reader off to diff
  something that was never at fault. It now tells those two cases apart, says
  plainly which one happened, and retries only the case where it heard nothing.
  A run that answers *wrongly* is still failed on the first attempt at full
  strength, and a genuine deadlock still goes red — a test made robust by
  dropping what it detects would be worse than the flake it hides.

## 5.7.0 — 2026-08-14 — tickets that run themselves

Most of this release is one story: a ticket now goes from a written spec to a
merged branch without anyone driving it. You file it, you start it, and Clodex
mints a worktree and a seat, delivers the spec, runs the suite, sends the work
to a cold reviewer that has never seen it, hands back rework with the must-fixes
attached, and merges when the review approves — reporting to the team lead only
when something needs a decision. Everything under it is the detail of making
that boring: work that gets dropped now gets noticed, alarms name what they
measured instead of guessing, and costs are attributed to whoever spent them.

The parts you notice outside that: a peer terminal survives a window reload
instead of coming back blank and leaving a shell running on the other machine,
and the Tickets panel works without a team and lets you edit the board.

- A peer terminal survives a window reload, and stops leaving a shell running on
  the other machine when it does not. Reloading the window left the far side
  still streaming for a seat nothing was watching any more — a live connection
  and a real shell process on someone else's box, held open by a view that no
  longer existed and with nothing left that could ask it to stop. Re-showing the
  seat then painted a blank pane, because the connection it needed was already
  taken. Closing a window did the same thing, permanently. Peer terminals are now
  owned by the window watching them and are released when it reloads or closes,
  so the shell on the other side goes away with the view, and a reloaded terminal
  comes back with its scrollback. Two windows watching the same seat no longer
  interfere: closing one leaves the other's terminal alone.
- A long review no longer gets reported as a stalled one. The ticket loop's
  stall alarm measured only how long a step had been running, so a reviewer
  working steadily through a large diff was announced as stuck once it passed
  the window. It now checks the reviewer itself before raising the alarm, using
  two signals rather than one: a review that is writing, or that is thinking
  about what to write next, is left alone. A genuinely stuck reviewer is still
  reported, and now names the seat and what was measured about it. Where the
  second signal cannot be read, the alarm still fires and says so rather than
  claiming more than it knows.
- A reviewer template that names a model is now honored. Setting `--model` in a
  reviewer template had no effect: the review path discarded the template's
  arguments wholesale, so every reviewer spawned on the default model however it
  was configured. `--model` is now carried through on its own — the rest of a
  template's arguments are still refused, deliberately, because a reviewer's
  whole premise is a tool cap that raw CLI arguments would walk straight past.
  A template whose `--model` names nothing usable now says so when the reviewer
  spawns, rather than falling back to the default model in silence — a silent
  fallback is the same failure one layer in.
- A reviewer that never starts is now restarted automatically instead of
  sitting silent. A freshly spawned reviewer seat can receive its scope and
  never take a first turn: the message that starts it is swallowed whole, and
  because the seat stays alive and idle every signal reads healthy, so nothing
  noticed until an operator happened to look. Clodex now re-sends the start
  nudge once, which is measurably enough to recover the seat, and reports it to
  the team lead only if the seat is still silent after that. The re-sent nudge
  carries no scope — the scope was never the part that got lost.
- A ticket whose seat no longer exists now says so. Previously it was reported
  as a quiet hand — advice to wait for a seat that had been retired — and once
  that first alarm had fired the ticket went permanently silent. It now names
  the situation and its three exits: reassign, cancel, or park.
- Terminal exec no longer loses characters out of the command it types. It
  abandons the current line, then waits for the shell's answer to go quiet
  before typing, because the signal that clears the line also discards input
  written alongside it — an operator running a command into a busy terminal
  could previously see a mangled command run, or `command not found` for a
  fragment of one. A one second ceiling on that wait means a shell that never
  stops talking still gets its command.
- The must-fix placeholder check no longer stalls on a long run of emphasis
  characters, and tolerates a trailing period after the placeholder
  (`**(none)**.`). A blockquote or other line prefix is still not emphasis, so
  `> *(none)*` continues to count as a must-fix.
- A test run that crashes or times out now keeps its output too, and saved
  output can no longer overwrite itself. The previous change kept the output
  of runs that FAILED; a run that died or hung was still reduced to its last
  few lines, even though it reverts the merge just the same. Saved files are
  now stamped, so a ticket reviewed more than once cannot overwrite its own
  earlier evidence, and they are published by rename — a save that dies
  partway can no longer leave a half-written file that reads as complete.
- The same failing output is now kept when a merge is undone. Clodex merges
  a reviewed branch, runs the suite again, and reverts the merge if that
  run fails — but the output of the run that justified the revert was
  discarded, which is the one report you cannot get back by re-running,
  since the tree has already been reverted underneath you. It is now saved
  and named in the escalation, and the message tells you to re-run instead
  only on the paths where the merge was actually undone. A save that fails
  no longer leaves a half-written file behind looking like the real thing.
- A reviewer's "no must-fixes" is now understood however it is emphasised.
  Clodex merges a reviewed branch automatically when the verdict accepts it
  and lists no must-fixes — but it read the list literally, so a reviewer
  who wrote the empty list in bold or italics had the merge refused and
  escalated as though the branch still had work outstanding. Markdown
  emphasis is now stripped before the list is read. The check that matters
  is unchanged in the other direction: a verdict that lists real must-fixes
  still blocks the merge, and a single-item list is still a list, not a
  placeholder.
- When the ticket loop sends a branch back because its tests fail, the
  failing output is now kept. The loop ran the suite, read the one-line
  summary, and threw the rest away, so the agent was told THAT its branch
  was red and had to reproduce the run to find out how. The loop now saves
  the run's output per ticket and per round, and names that file in the
  rework it sends back. If saving fails, the rework still goes out and says
  why there is no file — a rejection with no evidence is still a correct
  rejection.
- The team lead is now told when the ticket loop sends work back. A branch
  whose test suite fails is returned to the agent that wrote it, which was
  always the right recipient — but the lead only heard about it when that
  delivery FAILED, so the ordinary case was invisible to the person
  responsible for the ticket. The lead now gets its own summary: which ticket,
  which agent, how many rounds deep. The failing-test detail still goes only
  to the agent that has to act on it.
- A lead rejecting a ticket that the loop has just rejected no longer bounces.
  The two used to race: the loop reopened the ticket, and the lead's own
  rejection was then refused with an error reading as though it had already
  been handled, while the must-fixes it carried were left in a file nobody
  reads. Those must-fixes are now delivered to the agent as follow-up rework.
  Rejecting a ticket that never closed still points you at `task respec`,
  which remains the verb for that.
- A follow-up rework that could not be delivered no longer resets the ticket's
  stall timer. It used to count as activity whether or not it arrived, so a
  ticket that was going quiet for the worst reason — nobody could be told about
  it — bought itself another full window of silence before the watchdog spoke
  up. It is also no longer told that "no live seat holds" a ticket the lead is
  in fact holding itself.
- When a test run fails, its output is now kept instead of thrown away. The
  one-line summary that agents run tests through reported which tests failed but
  discarded everything explaining why, so the next step was always to run the
  whole suite again just to read the error — and a failure that only shows up
  under load might not come back. The full output of a failing run is now saved
  to a file the summary names. Large assertion diffs survive it too; they were
  being truncated at exactly the point the interesting part began.
- Two tests that failed at random under load now pass reliably, and for the
  right reason. Both were waiting out a fixed stretch of wall clock and then
  asserting on work that a busy machine had not started yet — so the suite went
  red on a healthy build often enough to make a green run stop meaning much.
  They now wait for the work itself: the hint test for the ranking pass to run,
  and the terminal-attach tests for the session token to arrive before typing
  into it. Waiting longer would not have fixed either one.
- The wire proxy's tests no longer wait out fixed stretches of wall clock
  before checking their results. Where the check was genuinely racing the work
  — the compressed responses, and the case where the client hangs up
  mid-stream — a slow machine could read the answer before it existed and fail
  a healthy build. They now wait for the event they are actually about.
  Elsewhere the wait was simply dead time, and the suite is quicker without it.
- A ticket whose review comes back ACCEPT is now merged for you. The team lead
  used to be the one running `git merge` after every verdict; the loop now does
  it, runs the full suite on the result, and reverts the merge if that suite
  goes red. Anything it will not do by itself — a checkout that is dirty, a
  branch that moved, a suite it was not allowed to run — comes back to the lead
  as a message naming the commit and the exact command to undo it, rather than
  being guessed at. Merges never overlap each other or a test run you started
  yourself. Nothing is pushed, and the changelog and the final `task accept`
  stay yours.
- A review that approves a ticket and says so no longer blocks its own merge.
  Reviewers write their verdict's must-fix section as "(none)" and then explain
  why nothing needs fixing; that explanation was read as the list of things to
  fix, so the auto-merge refused an approval that had no objections in it and
  sent the lead to resolve a contradiction that did not exist. A section that
  opens by declaring no must-fixes now declares none, whatever follows it. An
  approval that really does list must-fixes is still refused, unchanged.
- The "Clodex restarted" notice now reaches an agent in seconds rather than
  minutes. If a pane had an unsent draft open in it, the notice waited on a
  five-minute fallback, and opening two workspaces made it worse — the second
  one's restore cancelled the retry the first had scheduled. The notice now has
  its own short deadline and is delivered once, not once per workspace. It still
  never interrupts something you are in the middle of typing: it waits for the
  pane to go quiet first, for as long as that takes.
- Running the tests no longer writes to your own `~/.clodex`. Building the app's
  internals inside a test seeded the real library, materialized real scripts and
  swept the real agent registry — so a full suite run quietly edited the same
  directory the running app was using. Tests now build against a temporary root,
  and one that forgets to now fails loudly instead of reaching for your home
  directory.
- A hand working in a ticket's own worktree can now verify that worktree. The
  granted test command measured the team's main checkout for every seat, so a
  hand running it against its branch was handed the main checkout's result —
  green, and about code the hand had never touched. It now takes the tree to
  measure, refuses a path that is not a worktree of this repo rather than
  quietly falling back, and names the tree in its answer.
- A ticket dispatched to a seat that never picks it up is now reported. Four
  times in one night a seat was handed a spec and simply never started, and
  nothing distinguished that from a seat working normally — the log recorded
  only that the send was attempted. A dispatch that produces no sign of life is
  now redelivered once and then escalated to the lead, and a spec parked for a
  busy seat is correctly left alone rather than resent to a seat that already
  has it.
- A dispatched ticket now tells the seat how to close it. Every dispatch is
  long enough to arrive as an attachment, so the one line a seat sees before
  deciding whether to open it had to carry the ticket's id and the closing
  command — otherwise the instruction for finishing the work sat behind the
  very step it was meant to save.

- A ticket whose spec turned out to be wrong can now be corrected in place with
  `task respec`, rather than cancelled and refiled — which burned its id, its
  history and the link to its notes. If the ticket is already with a hand, the
  corrected spec is delivered marked as a correction, so the hand keeps its
  working tree and its context instead of starting over. A ticket nobody is
  working on yet is corrected on the record, and the reply names the verb that
  will send it.
- The guard that checks every intent in the code is exercised by a test now
  reads the code as code. It had been pairing quote characters over raw bytes,
  so a backtick inside a comment opened a "string" that ran on for lines —
  dropping real intents from the set it checks while collecting a thousand
  fragments that were never intents at all. Comments, regular expressions and
  nested template interpolation are now understood, and the count the guard
  reports is one you can trust.
- That same guard now also refuses to read a predicate it does not understand,
  rather than quietly reporting on the part it could parse.
- The guard that keeps the intent parser and its test corpus in step now also
  covers the sub-verbs that decide how an intent's body is read. That set is
  derived separately from the one the earlier guard checks, so a sub-verb could
  be added to it and go untested — the same way one went untested for a full
  release cycle before.
- A ticket reviewed more than once now reports each round's cost separately.
  The review seat was named from a counter that is freed when a seat retires,
  so a second round could reuse the first round's label — or come out ordered
  backwards. The round is read from the ticket itself now, and the seat is
  named for the ticket and round it belongs to, so it is also findable in the
  roster while it works.
- A ticket's automatic test run no longer reports green over a dependency set
  the branch has stopped declaring. It compares the branch's declared
  dependencies against the checkout it borrows `node_modules` from, and holds
  the ticket for you instead of reviewing work whose suite only passed because
  the borrowed tree still carried a package the branch dropped.
- `node_modules` is ignored again on a fresh clone. The entry only matched a
  real directory, so the symlink a ticket run creates showed up as an untracked
  change on every machine except one that happened to carry a local exclude.
- The guard that keeps the intent parser and its test corpus in step now covers
  `[agent:team …]` as well as `[agent:task …]`, and a new check makes sure a
  future family of sub-verbs cannot be added without being covered too — whatever
  its verbs are spelled with. A sub-verb went untested for a full release cycle
  this way.

- A stalled ticket's alarm now tells you what the seat was actually doing. It
  names the seat's last tool call — and distinguishes a call still in flight
  from one that died mid-write — alongside the branch's commit count and
  whether the tree is dirty. A dirty worktree on its own never separated a
  working seat from one killed mid-turn, which is how a genuinely dead seat
  got dismissed as busy.
- A stall that nobody answers now re-escalates on a doubling schedule
  (30m, 1h, 2h, 4h) instead of speaking once and going quiet. The doubling is
  what keeps an unattended stall visible without flooding the prompt stream:
  an 8-hour stall speaks about five times, not sixteen.
- The stall watchdog no longer alarms about tickets that were filed but never
  started. Opening a ticket for a role records that role as the assignee, so a
  backlog ticket looked dispatched to the watchdog even though no seat was ever
  spawned and nothing could be stalling. Twenty-eight open tickets were in that
  state, and with the new escalation schedule above they would have produced
  roughly 140 alarms a night about work nobody had started.
- A ticket's verify step now runs the test suite in the ticket's own worktree
  before a reviewer is spawned, so nobody is asked to review a branch that does
  not build. The suite runner gets its own process group and is killed as a
  group on timeout: it blocks in a synchronous spawn, so the previous kill left
  the inner test process running and still holding ports, which deadlocked the
  next run against a lock it had inherited.
- Fixed a packaging test that only ever passed in a checkout where a build had
  been run: it asserted the existence of directories that are gitignored and
  untracked, so it failed in every fresh clone and every ticket worktree.
- The ticket board no longer flags filed-but-unstarted tickets as stalled, and
  a ticket dispatched from the board is now recorded as started. The board kept
  its own copy of the stall rule and did not get the fix above, so the same
  twenty-eight tickets stayed lit on screen. Fixing only that would have been
  worse than the bug: assigning a ticket from the board delivers its spec but
  never stamped a start time, so a board-dispatched ticket would have read as
  never-started forever — invisible to the board's flag and to the watchdog
  alike. A stall nobody is told about is the more expensive direction.
- A ticket's artifact directory is now found anywhere in its spec, not only on
  the first line. A spec that named its task dir lower down left the review
  step with nowhere to write the diff, so it computed one and threw it away —
  measured nine times in a night, the largest discarding 78KB, twice on the
  tickets that fix the review loop itself. The scan is a strict superset, so
  any spec that resolved before resolves to the same directory now. The loop
  also checks that a destination exists before spending a full-branch diff on
  it, and when there is none it names a recovery that works: the suggested
  command is parsed by the real intent grammar and exercised end to end, so
  renaming an intent breaks the test rather than quietly leaving the advice
  pointing at a command nobody can run.
- Fixed a stall-sweep test that could not have caught the bug it was written
  for. Every exemption fixture had a single-element board, so an exemption
  that skipped the entire remaining sweep instead of just its own ticket
  looked identical to a correct one, and would have silenced every alarm after
  the first exempt ticket with the suite still green.
- A review verdict on a ticket now tells the lead it arrived. It was written
  to the ticket record and nowhere else, so the only way to learn a review had
  finished was to poll the board — while an ad-hoc review scoped by a path
  reported back normally. The record is still the source of truth and the full
  verdict is still kept out of the inbox, since one measured verdict ran to
  nearly 16KB; what arrives is a summary with the verdict, the round and the
  must-fix count. The full text is written beside the ticket's review diff in
  its own task directory, so it outlives both the reviewer and the half-hour
  sweep that used to be the only copy.
- Two agent commands of the same kind in one message no longer collapse into
  one. Their de-duplication key ignored the ticket id, so `[agent:task start
  t1]` and `[agent:task start t2]` looked identical and the second was dropped
  with no error to the sender — measured on two ticket approvals emitted
  together, where only the first took effect and the second's worktree and
  branch survived unnoticed. It affected every command carrying an id, and
  `team role-rm` across different roles. Genuine double-pastes still collapse,
  which is the direction that matters: the key can only tell more things
  apart, never fewer.
- Fixed a test that had been passing without checking anything since the
  `task start` command was added. It compares the command parser against a
  frozen copy of the parser it replaced, over a corpus harvested from three
  test files — and the file exercising `task start` was not one of them, so
  the frozen copy never learned the command and the comparison stayed green.
  The corpus now asserts that every command in the real grammar appears in it,
  so the next command added cannot slip through the same gap.
- A repeated stall alarm now says which rung of the escalation ladder it is on.
  Every alarm from the second onward said "repeat 1", so the 1h, 2h and 4h
  warnings were indistinguishable from each other and the number was simply
  false — in a message whose whole purpose is to be trusted when it says
  something is wrong.

- A retired role field in `team.json` now says so on load, instead of vanishing
  once the file claims a current schema version. `roles.reviewer.tools` looks
  like a capability restriction and enforces nothing — the real cap is in code —
  and a version-stamped manifest dropped it in silence, so the file kept reading
  as policy. The warning partitions by measured effect rather than by key name:
  a key is described as still-read only when deleting it actually changes the
  role, which matters because `worktree` is honored for an exact `true` on a
  non-reserved role with no explicit `dispatch` and inert everywhere else.
  Telling the owner of an inert `worktree: false` to "write `dispatch:
  \"worktree\"` instead" would have converted a standing role into one that
  mints branches nobody asked for.

- Reporting a ticket done now runs the review, instead of asking the lead to.
  `[agent:task done]` recorded the report and stopped there: the lead had to
  notice the ticket, check the branch existed and carried commits, materialize
  the diff, assemble a scope out of the spec and the report, and only then spawn
  the reviewer — six manual steps per ticket, every one of them the same. Closing
  a ticket now verifies its tree (the branch exists, the base is an ancestor of
  its HEAD, there are commits to look at), writes the diff, builds the review
  scope from the ticket's own spec and report, and spawns the cold reviewer
  itself. Anything that stops it — a missing branch, no commits, a base that
  drifted, a reviewer that cannot be spawned — is escalated to the lead with what
  it found and what it had already done, so a loop that stops says why. The lead
  still merges, and still only after a verdict.

- The terminal's shell refusal no longer reads as a version treadmill. When your
  shell is a bash too old to report command results, the message used to name two
  version numbers and point at Homebrew — which reads as "your machine is behind"
  when the truth is the opposite. bash 4.4 is from 2016; macOS still ships 2007's
  3.2 as `/bin/bash`, so the newest Mac reports the same version as the oldest.
  The refusal now says that, says nothing needs updating, and offers zsh first —
  it has been the macOS default since 2019, so it is already there and needs no
  install. It also tells you to restart Clodex afterwards, without which the
  advice quietly does not take: the shell is read from the app's own environment
  at launch, so changing it and opening a new tab reproduces the same refusal.

- Filing a ticket and starting it are now two acts. `[agent:task add]` wrote the
  ticket and immediately minted its branch, its checkout and its teammate, so a
  lead who wanted to think about a ticket before running it had to remember to
  park it — and "do not start yet" written in the body was read by nobody. `add`
  now writes the ticket and starts nothing; `[agent:task start <id>]` mints the
  tree and the seat and delivers the spec. A ticket you have not started is
  simply one you have not started, and the board says so.

- A cold reviewer's verdict on a ticket now lands on the ticket. It was delivered
  to the lead as a message, so the finding of a full review existed only in one
  agent's conversation: if that agent compacted, or the reviewer's report arrived
  while it was busy, the verdict was gone and the review had to be paid for
  again. The verdict, its must-fixes and its round number are written to the
  ticket record, which outlives every seat involved. A review you asked for
  yourself with `[agent:team-review]` still reports back to you, unchanged.

- A cold reviewer now boots already knowing what it is reviewing. The scope you
  pass to `[agent:team-review]` was sent to the new seat as a message, which meant
  it arrived at the seat's first turn — and a message written while the CLI is
  still drawing its interface is wiped by it. The seat then sat idle, looking like
  it was thinking, holding a briefing that said how to review but not what; the
  lead had to notice and resend. Six times in one day. The scope is now part of
  the reviewer's prompt, present before it takes a turn at all, so there is no
  moment at which it can be lost — and it survives a compact, which the message
  did not.

- How a role gets its work is now a named choice you can see and change. Whether
  a ticket went to the role's live seat or minted a fresh one in its own branch
  and checkout used to be a `worktree: true` boolean that only a hand-edit of
  `team.json` could set — a field with two behaviours, one of which had no name.
  It is now `dispatch`, set from the team popover's Roles section: `standing`
  hands the spec to the seat already holding the role, `worktree` gives the
  ticket its own branch, tree and teammate. Existing team files keep their
  setting; the old key is still read, so a file nobody has edited behaves as it
  did before, and is rewritten the next time any role changes.

- Ticket branch names are readable again. The branch was slugged from the
  ticket's first line, which is also where the dispatch format asks for a link to
  the task folder and where a lead naturally writes the ticket number — so the
  branch ended up repeating the number, swallowing the folder path, or, when a
  lead guessed the number before the board issued one, asserting a ticket that
  does not exist. The slug now drops a leading number and any folder path, and
  truncates on a word boundary rather than mid-word. The ticket's link to its
  folder is unchanged; only the branch name is.

- Finishing a ticket is now one step. `[agent:task accept <id>]` closes it,
  retires the seat, removes its worktree and deletes its branch — but only after
  git confirms the branch really is merged into the base. If it is not merged, or
  if the check cannot run at all, nothing is removed and it says why. Accepting
  also records which session did the work, so a seat can be brought back later
  for a hotfix instead of being reconstructed from scratch.

- Retiring a seat no longer claims a directory has uncommitted work when it
  simply is not there any more. Removing a merged worktree before retiring its
  seat — the correct order — made the confirmation report uncommitted changes in
  a directory that had just been deleted, and tell you to go commit them. It now
  distinguishes a tree it could not inspect from one that is genuinely dirty.
  Both still archive the seat rather than discarding it.

- Asking for a test run while one is already going now says so, instead of
  timing out. The refusal existed but could never be seen: the script waited the
  full 120 seconds before printing it, and the exec entry killed the run at
  exactly 120 seconds, so the caller got an unexplained timeout. It now gives up
  after 30 seconds and reports which run holds the suite and how long it has been
  going — enough to tell a healthy run from a wedged one.

- The Tickets panel no longer needs a team, and can now edit the board. It used
  to find boards by walking the list of teams, so a project without one showed
  nothing at all; it now lists projects directly, with team membership shown as
  extra detail where it exists. Tickets can be opened, re-specced, assigned to a
  live session, closed and cancelled from the panel — previously it was
  read-only and every change had to go through an agent. Editing is desktop-only;
  the browser frontend stays read-only. Note that closing a ticket here does not
  hand the seat its next ticket or write the cost record, which `[agent:task
  done]` still does.

- Tickets no longer require a team. `[agent:task add/list/done/...]` used to
  refuse outright unless a `team.json` owned the session's directory, so filing
  a note to yourself meant first inventing a team to be your own lead. The verbs
  now work in any git repository, keyed to that repo's ticket board — the same
  board a team in that repo would use, so tickets filed solo are still there
  after a team is created. Outside a git repository the verbs still refuse,
  since there is no project for a ticket to belong to.

- Ticket boards copied to the new per-project location now re-sync themselves.
  The copy ran once and was then locked, so a board copied while a ticket was
  still being worked kept the half-finished version forever — one ticket showed
  as open after it had been closed, and the stall watchdog nudged about it. Each
  launch now refreshes any record the old board has a newer version of, and stops
  doing anything once the old board goes quiet.

- Bundled wirescope updated to v0.6.51. The `/_session` view labelled each block
  with its position in the request payload, which looked like a count of how many
  times that message had been sent and was not one — a request carrying a message
  plus the system message alongside it showed as two calls when only one crossed
  the wire. Blocks now read `call 3 x16`: which call first carried it, and how
  many have re-sent it since. The header gains an API-calls count next to turns.

- The ticket board now belongs to the PROJECT rather than to the team, so two
  teams working one repo share one board instead of each keeping a private list
  the other cannot see. Existing boards migrate themselves on first launch: your
  tickets are copied, never moved, and the old file is left where it is. A board
  that cannot be read is skipped and retried next launch rather than replaced.

- Seat spawn/retire notices now go to the team lead alone. Every seat on the
  project used to get them, so a hand mid-task was woken to be told that an
  unrelated reviewer had restarted — news it cannot act on. Who is up is the
  lead's business. Each seat still boots with an accurate roster; only the
  interruption is gone.

- A reviewer template whose `tools` is not a list, or is an empty one, no longer
  spawns a reviewer holding every tool the cap allows. Both cases used to be
  indistinguishable from leaving `tools` out, so a typo in the template granted
  more than it asked for — the one direction that should never happen by
  accident. Each is now refused with the edit that fixes it: make the value a
  list, or put allowed tool names in it. Leaving `tools` out still means "accept
  the full set", unchanged.
- A cold review is now refused, with an explanation, when the reviewer template
  asks for tools that share nothing with what a reviewer is allowed
  (`Read`/`Grep`/`Glob`). That combination used to spawn a reviewer with every
  tool disabled — a seat that could not open the diff it was reviewing, and
  reported on it anyway. The refusal names what the template asked for and what
  is allowed, and no reviewer name is consumed. Templates that narrow to some of
  the allowed tools, or name none at all, are unaffected.
- A reviewer template's auto-compact opt-out now applies to the reviewer seat.
  Turning auto-compact off in a template used for cold reviews had no effect —
  the setting was read on other spawn paths and skipped on that one, so the seat
  compacted anyway with nothing to say it had. Templates that do not set the
  field are unaffected.
- A template environment key that is refused now says which of the two problems
  it hit, on every path that spawns a seat. A key outside the allowed set needs
  operator approval; a key whose value is not a string needs the value quoted.
  One path reported the second as the first, sending operators to ask for
  permission they already had.
- Ticket cost is now attributed to the seat that actually did the work. A
  ticket filed against a role is recorded against the seat it was handed to,
  including when the original seat died and a sibling picked the work up on the
  next respawn. Previously the record kept naming the seat the ticket was first
  pinned to, so a rollup could publish a dead seat's lifetime spend under work
  somebody else did. Where the record and the delivery disagree about who
  worked it, the cost says the seat is unknown rather than picking one.
- Ticket boards name the role a ticket was filed under rather than the seat it
  was handed to, in the tickets viewer as well as the built-in boards. Replies
  suggesting a recovery command name the role too — suggesting a seat that has
  since gone would hand back a command that bounces.
- A team role now declares only the four things something actually reads:
  `template`, `prompt`, `brief`, and `dispatch`. The other five —
  `instantiate`, `standing`, `tools`, `type`, `ephemeral` — were declarations no
  spawn path consumed, so setting one changed nothing while reading exactly like
  configuration. `tools` was the worst of them: a role that appeared to cap a
  seat's tools did not, and the only real cap lives in code. Team files carrying
  the old fields are migrated in place the next time any role is edited, and are
  read correctly until then.
- Ticket work now reports what it cost. Closing a ticket writes a `COST.json`
  into its task directory: the spend of the seat that worked it, how many
  commits landed on its branch, and two counters for the waste the rollup exists
  to expose — work redone after a rejected review, and worktrees left behind by
  retired seats. Where the seat that spent cannot be identified with certainty
  the record says so rather than guessing, since a confident wrong number
  poisons every total that sums it.
- The `clodex-team` roster no longer annotates roles with a field the schema
  deleted. It read `team.json` directly rather than through the shared loader,
  so it had kept rendering `instantiate` — which would have silently vanished
  from the line once a team file migrated.
- Plugins can ask whether a worktree is dirty. `host.lib.gitWorktree.isDirty()`
  reports whether a checkout holds work git would track, so a plugin can warn
  before an action that would discard it.
- A template's environment keys are now reported when they are refused, on
  every path that spawns a team seat. A key outside the allowed set and a key
  whose value is not a string are different problems, and they are now named
  differently — previously an allowed key with a mistyped value was reported as
  needing approval the operator already had. Ticket seats announce refused keys
  too; they used to drop them silently while other paths said so.

- Retiring a teammate no longer abandons its worktree. A discarded seat's
  checkout was left on disk with nothing pointing at it — retiring dropped the
  only record naming the tree, so neither Clodex nor the sidebar could find it
  again, and any commits on its branch that had not been merged were stranded
  there. The confirmation said its state lived on in the task artifact, which
  was true of its notes and not of its code. Retiring now removes the checkout,
  and archiving still keeps it, since an archived seat is resumable and that
  checkout is what it resumes into.

## 5.6.0 — 2026-08-11 — Teams in the menu bar, and a clock that knows you are working

- **Agents no longer look idle while they are working.** The idle time shown
  for a session — in `[agent:who]`, in the sidebar, and in the tray — measured
  how long ago the activity LABEL last changed, not how long ago the agent last
  did anything. An agent taking request after request without changing state
  stayed labelled "thinking" while its clock ran, so a long turn reported
  minutes of idleness. The same number decides whether a message to an agent is
  delivered or held until its next turn, so busy agents had messages parked and
  cold ones woken. It is now stamped from the agent's actual traffic. Restart
  behaviour is unchanged: a resumed session still dates from its last real turn
  rather than from the restart, and a session whose files carry a clock ahead of
  the machine's no longer keeps that wrong time permanently.

- **Teams are reachable from the menu bar.** A new Teams menu lists every team,
  opens its roles editor, and — the part that was missing — creates a team
  without spawning a seat for it. Until now a team could only be born as a side
  effect of creating a session, and the only way to edit one was an unhinted
  right-click on a sidebar group header, which exists solely when the sidebar is
  grouped by Project. That right-click still works; it is no longer the only way
  in. The menu also stays for a box with no teams at all, since that is exactly
  the box that needs to create its first one.

- Long turns no longer die at ~5 minutes of stream silence. Clodex now spawns
  every seat with the Claude CLI's stall threshold raised to its maximum of 30
  minutes, which mostly matters behind a proxy, where a slow first token used to
  surface as `API Error: Response stalled mid-stream.` This is a floor, not an
  override: a value you set in any env scope (global, workspace, or session)
  still wins. It has one cost worth knowing — setting the variable at all takes
  the CLI off its server-side default, so a future upstream change to that
  default no longer reaches you in either direction.

- A second agent asking for a reboot too soon after another one is no longer
  told "a reboot happened" when none has. Since restarts now wait for an
  all-idle window, the earlier request may still be pending — or have been
  cancelled or dropped without ever restarting anything. The refusal now says
  a reboot was *requested* that long ago, which is the fact Clodex actually
  knows.

- Reboot: a deferred restart that is abandoned no longer reports itself to a
  seat that merely shares the requester's name. A seat killed and recreated
  under the same name during the wait — which can run up to 30 minutes — was
  receiving a parked "reboot DROPPED" for a restart it never asked for.

## 5.5.3 — 2026-08-11

- `[agent:reboot]` no longer interrupts working agents. It used to relaunch
  half a second after the request, which landed mid-turn and cut off whatever
  any session happened to be streaming — including agents that had nothing to
  do with the reboot. It now waits for every session to go quiet before
  restarting, giving up after 30 minutes rather than waiting forever. Measured
  against a month of traffic: about a fifth of all mid-stream cutoffs were
  caused by this, and 19 of 25 reboots interrupted at least one agent.
- If a pending restart is abandoned, the requesting agent is now told why.
  Previously it was always told sessions had stayed busy for 30 minutes, even
  when the operator had cancelled the restart by hand a moment earlier — and it
  was invited to ask again, which turned a deliberate cancel into a loop. A
  cancelled restart now says so and says not to re-request it.
- The "restart dropped" notification no longer claims the restart was
  cancelled, and names the agent that asked for it when an agent did.
- **Keep-warm "Always" is no longer silently switched off overnight.** This
  corrects the behaviour described in 5.5.0: a rejected ping that looked like
  an expired credential used to clear the Always setting from the session's
  record, on the reasoning that Clodex cannot refresh your credentials for you.
  That reasoning was wrong. The CLI refreshes its own token on its next real
  turn, so the rejection is temporary — but the erasure was permanent, and the
  seat came back cold with nothing to show why. Measured on one box: every such
  disarm happened overnight, and a seat that missed the erasure by chance
  recovered on its own about twelve minutes later and stayed warm for six more
  hours. Now no ping failure of any kind, credential-shaped or not, can clear
  what you set: the strikes still stop that round of pinging, and the seat
  picks it back up on its next turn. Only you withdraw an Always.
- Traffic optimization updated to wirescope v0.6.50, which drops the
  boiling-pot analysis that measured out negative and was removed from Clodex
  last release. No change to how requests are handled.

## 5.5.2 — 2026-08-11

- Fixes the Workbench being unusable over web access, where the file tree
  showed nothing and no button or the close X responded to a click, though they
  still lit up on hover. It looked like something invisible was covering the
  panel; in fact the panel had never finished being built. Hiding the two
  desktop-only browse buttons in 5.5.0 aborted the rest of the setup, so most
  of the Workbench was never connected to anything. Desktop was unaffected.
- The release now opens a real window and checks that the interface actually
  starts before it builds anything. Nothing in the previous checks ever loaded
  the interface, which is how 5.5.0 shipped with a sidebar that drew nothing —
  a release that reproduces that failure now stops instead of publishing.
- Running the test suite against a filename that does not exist is refused by
  name instead of quietly reporting success over a run that executed nothing.
- The test suite now refuses to report success when a filter (a test-name or
  skip pattern) matched nothing at all. It previously counted the files it had
  opened and filtered away as passes, so a mistyped pattern produced a green
  run with a plausible-looking number of passing tests and nothing verified.
- The release's startup check now runs against a clean, throwaway profile
  rather than whatever state the app on that machine had accumulated, so a
  failure that only affects a first-time user can no longer pass it. It also
  fails instead of hanging if the app never finishes starting.
- Removes the Boiling Pot, the per-file token-carriage report on the View menu,
  along with the background counting that fed it. It was built to find files
  being read wastefully; measured against a month of real usage, the waste it
  was looking for came to well under a tenth of a percent of spend, and most of
  what it did find was scratch files rather than code. Nothing else used it, so
  it went rather than kept collecting. Existing counter files are left alone.

## 5.5.1 — 2026-08-11 — v5.5.0 loaded no sessions; upgrade straight past it

- **Fixes a v5.5.0 regression that left the sidebar empty.** 5.5.0 moved the
  file peek and report panel to the document root so they would stop opening
  behind the inbox drawer. They landed after the tag that loads the interface,
  which runs while the page is still being read, so both were missing at the
  moment the code that wires them looked for them. That threw, and the throw
  stopped the rest of the interface from starting — no session list, no agents.
  Only 5.5.0 is affected; 5.4.0 and earlier are fine, and the stacking fix that
  release shipped is unchanged and still works. If you installed 5.5.0, replace
  it with this build.

## 5.5.0 — 2026-08-11 — notes you can click, folders you can browse

- **Links and file paths in inbox notes are now clickable.** Agents routinely
  put a URL or a `renderer.js:71` in a `[agent:notify-user]` note, and both used
  to be dead text you had to retype. A URL opens in your browser; a path opens
  the same file peek a path click in the terminal does, jumping to the line if
  the note named one. Paths in notes whose author has since exited cannot be
  resolved and say so rather than failing silently, since notes deliberately
  outlive the seat that raised them.
- **The Workbench can now browse any folder, not just the session's own
  directory.** "Go to Folder…" in the Files panel opens a native chooser, and
  "Up" steps to the parent. The chosen folder becomes the working root for
  Source Control too, so the two panels can never end up showing different
  trees — if you browse into a different repository, Source Control shows that
  repository. The banner that already appeared for a selected worktree now
  appears for a browsed folder as well, and says "folder" rather than
  "worktree", because it is what tells you which tree a Commit is about to
  write to. Clicking it returns you to the session directory. Nothing is
  remembered across restarts: Clodex always reopens on the session's own
  directory.

- **Keep-warm can now be set to "Always" on a session that should never go
  cold.** The fire button's menu gains an Always option next to 1/4/8 hours.
  Unlike a duration it is a property of the seat, not a one-off arming: it has
  no deadline, and it re-arms itself when you restart Clodex, so a lead agent
  stays warm through an absence longer than you planned for. It still stops on
  its own if two pings are rejected in a row. When the rejection is your
  credentials — which Clodex cannot refresh for you — the setting is cleared
  along with it, so it will not quietly start again on the next launch; a
  rejection of any other kind stops keep-warm for this run only and leaves
  Always set, so restarting Clodex picks it up again. Picking a duration
  afterwards replaces it. The button reads "held always" rather than counting
  down to a deadline that does not exist. Available on sessions whose keep-warm
  is handled in-process; sessions routed through an external proxy keep the
  1/4/8 choices.

- **Keep-warm no longer gives up because your network hiccupped.** A dropped
  connection, a closed laptop lid, or an overloaded upstream now counts as a
  ping declined rather than a ping failed, so it does not spend the two-strike
  stop. Only a rejected credential does. Before this, two unlucky minutes
  offline were enough to switch keep-warm off — and on a seat set to Always,
  to erase that setting for good while you were away from the machine.

- **Keep-warm survives `/clear`.** Clearing a session's context starts a new
  conversation underneath it, and the keep-warm hold used to stay attached to
  the old one — leaving the session quietly going cold until Clodex was
  restarted. It now hands over to the new conversation, and the old one is
  released rather than left behind burning a little CPU every minute for the
  rest of the session.

- **Peer sections in the sidebar fold, and a new workspace starts folded.**
  Click a peer's header to collapse it — the caret and the hidden-session count
  match the local group headers. The fold is remembered per workspace, so a
  workspace opened for one project no longer greets you with every session on
  every peer you have ever connected to; peers stay folded until you open them
  there, including peers that appear for the first time. Pausing a peer is also
  reachable again: it is on the header's right-click menu, and unlike the ⓘ
  popover's button it works on a peer that is offline — which was the one case
  where you could not pause at all. The popover's button now says "Pause" too,
  matching the "paused" the header has always shown.

- **The file peek opens above the inbox drawer, not behind it.** A path
  clicked in a note used to open the peek underneath the drawer that
  launched it. `#main` is `position: fixed`, so a full-screen overlay
  nested inside it was flattened to `#main`'s stacking order however high
  its own z-index; the peek and the report panel now live at the document
  root. Also fixed for the report panel, which had the same latent trap.
- **The Workbench's browse controls no longer appear on the web frontend.**
  "Go to Folder…" and "Up" are desktop-only: repointing the root from a
  browser would let the read methods walk any directory on the server, so
  the write is refused there. The buttons used to be present and fail into
  a toast; now they are absent.

## 5.4.0 — 2026-08-10 — A branch and a checkout for every teammate

- **Teammates can now work on the same repo at the same time, each in its own
  checkout.** `[agent:spawn name:X cwd:Y worktree:<branch>]` boots the new seat
  in its own `git worktree` on that branch, so two agents editing the same
  project no longer fight over one working tree — one can be mid-edit on a
  feature while another runs the tests. The branch is created if it does not
  exist and checked out if it does, and the tree is removed along with the
  session when you delete it. A spawn that fails cleans up the tree it made
  rather than leaving it behind.

- **A team role can now get a branch and a checkout per ticket, automatically.**
  Set `"worktree": true` on a role in its `team.json` and every ticket the lead
  opens for that role mints a branch named after the ticket, spawns a teammate in
  its own branch, and points the ticket at that teammate rather
  than the role. The teammate starts in the project as usual and is told where
  its worktree is, at the top of the ticket. One ticket, one branch, one
  teammate — so several can run at
  once without sharing a working tree, and the branch is there to review and
  merge whether or not the teammate is still alive. Roles are opted out by
  default, so existing teams work exactly as before. If the worktree cannot be
  created the ticket is still opened and stays with the role — it never quietly
  falls back to the shared checkout. The branch forks from the tree the lead is
  actually looking at, not from the default branch, so a ticket written against
  unpushed work reaches its teammate as described. Filing a ticket ahead of time
  and releasing it later gets the same treatment as opening one directly.

- **Re-assigning a ticket that already has a checkout does the right thing
  either way.** Assigning it back to its role while its teammate is still working
  now just re-sends the spec to that teammate, instead of handing the ticket —
  and the location of its checkout — to whichever teammate answered for the role
  first, who was mid-work in a different branch. And if the teammate is gone, the
  same command brings up a replacement on the *existing* checkout, so the commits
  it left on the branch are still there; previously the ticket came back
  unassigned with a git error. A checkout you deleted yourself is noticed and a
  fresh one made, rather than the teammate being sent to a directory that is no
  longer there. If the teammate is merely archived rather than gone, the ticket
  says so and tells you the two ways out — unarchive it, or delete the session to
  free the name, which also deletes its checkout, so anything left uncommitted
  there goes with it (committed work stays on the branch). And a ticket whose
  checkout is still held by a live teammate is not moved to another one: you are
  told who holds it, and nothing is changed — not the ticket, and not the teammate,
  which is never told its ticket moved when it did not. That holds whichever
  teammate or role you were moving it to, including ones that have no checkout of
  their own, since it is the ticket's checkout at stake. A parked ticket also stays
  parked through a refused move rather than being quietly dispatched by it.

- **Deleting an old teammate no longer deletes the checkout its replacement is
  working in.** When a ticket's replacement takes over the existing checkout, the
  old teammate's session stops pointing at it, so deleting that leftover row does
  what it says instead of pulling the tree out from under the live one. That holds
  whether the replacement inherited the checkout or got a fresh one in the same
  place — deleting a checkout's folder by hand frees the name, and the next one
  lands right back on it. It also holds when the teammate started up and then
  failed partway: its checkout is still recorded against it, so deleting it
  removes the tree instead of leaving it behind with nothing pointing at it.

- **Deleting a worktree's folder by hand no longer burns its branch.** git keeps
  the bookkeeping entry when the directory disappears from under it and then
  refuses to check that branch out anywhere else — `already used by worktree at`
  a path that no longer exists. Clodex now clears those dead entries before
  making a worktree, so a branch stays usable after an `rm -rf`.

- **Teammates now commit their own work, and the lead merges it.** The shipped
  team prompts previously told every hand never to commit, which made sense when
  they all shared one working tree and would have been committing over each
  other. With a branch and a checkout each, that rule left their work invisible:
  nothing a reviewer or the lead could look at until it was hand-carried. A hand
  now commits to its own branch as it works, the lead merges after the review
  verdict, and pushing stays with you. A hand that is *not* in its own worktree
  still leaves committing to the lead.

- **A teammate working in a worktree stays on its team.** Team membership was
  decided by directory: since git puts a worktree *beside* the project rather
  than inside it, a seat that moved into one silently dropped off the roster and
  stopped being reachable for tickets — which the lead saw as "no live seat yet",
  a waiting message for something that was never going to arrive. A team is now
  identified by its repository, so every worktree of it counts as the same
  project.

- **Agents stopped being told to reply to notifications that nobody sends.**
  Roster and team notices arrive from a stand-in sender called "team", and each
  one invited a reply. Session names are shared across the whole app, so if any
  session happened to be named `team`, those replies went to it — an unrelated
  agent, in another workspace, receiving fragments of conversations it was never
  part of. System notices no longer advertise a reply address. The same applied
  to `reminder`, `memory` and `reboot`.

- **An agent asking for its team's ticket board now receives the board.** A
  registered exec command replies to the agent with the last line of what it
  printed, which is the right answer for a command that reports a single verdict
  and the wrong one for a listing — the agent that asked for its tickets got the
  footer ("200 done, 33 cancelled") and no rows, and nothing about the reply said
  a board had been dropped. A command whose answer is genuinely several lines can
  now say so in its definition (`replyMaxBytes`) and have those lines delivered,
  with an explicit note when there were more than the budget allowed. Commands
  that report one line are unchanged.

- **A malformed monitor request can no longer write outside its own directory.**
  `clodex-monitor` used the agent name and monitor id from the request as
  directory and file names without checking them, so a request naming a path
  instead of a name could reach elsewhere on disk — including the file cleanup
  removes. Both are now checked, by the same rule the rest of the app uses for
  session names.

- **A resumed agent is now told when Clodex was upgraded underneath it.** An
  agent's system prompt is written once, when its conversation starts, and
  rewriting it later would re-bill the whole conversation — so a session you
  resume after updating Clodex carries the prompt it was born with. Until now it
  learned about the new version only if the prompt's own text had changed, which
  most releases don't do: an intent that kept its name but changed its arguments
  would just quietly keep being used the old way.

  Such a session now receives one line at its next message, naming the version
  it was last running under and the one it is running under now, and saying the
  running app wins where the two disagree. Sessions started fresh get nothing —
  they are already current. Nothing is sent for an upgrade that happened before
  this feature existed, since there is no record of what to compare against; the
  first resume establishes the baseline and the next upgrade is announced.

  Underneath it is a general per-session notice queue, so future one-off
  advisories that are in no rush can ride the same channel.

- **A peer reached over `https://` is now actually encrypted.** Clodex has
  always accepted an `https://` peer URL, and the command-line client always
  dialled it properly — but the app's own peer connection dialled every peer in
  plain HTTP regardless, while sending your peer token on each request. If you
  run a peer over TLS, that token was going over the wire in the clear. It now
  dials TLS for `https://` URLs, on port 443 unless you name another.

  One consequence to know about before you update: a peer whose certificate is
  self-signed or issued by a private CA will now fail to connect rather than
  quietly falling back to an unencrypted connection. That is the point of the
  fix, but it is a real change if that describes your setup.

- **Agents whose names begin with `_`, `.` or `-` can reach the network again.**
  Such a name has always been legal to create, and the session looked completely
  healthy — but the request router rejected it, so every request that agent made
  failed and it never reached Anthropic at all. The router now accepts the same
  names the app lets you create. Paths like `..` stay refused.

- **A container mount at `/` is refused instead of silently shadowing
  everything.** The sandbox checks that your mounts do not collide with the
  directories it manages, and every specific one was caught correctly — but `/`
  itself slipped through the check and took precedence over all of them.

- **Host paths with unusual characters no longer corrupt the sandbox config.** A
  directory containing a quote, a backslash or a newline produced a broken
  container definition; a Windows-style path could stop it loading entirely.

- **The new-session directory suggestions no longer span workspaces.** The
  "popular" list was built from every session on the machine, so it could
  suggest — and reveal — directories belonging to a different workspace. It now
  reflects only the workspace you are in, which does mean a shorter list.

- **A dropped streaming connection now gives up instead of retrying forever.**
  If reconnecting succeeded but the handler setting it up kept failing, the
  retry budget reset on every attempt, so the backoff never grew past its first
  step and the give-up path was never reached.

- **A workspace holding only archived sessions no longer looks empty.** The
  workspace rows in the Window and tray menus counted running sessions only, so
  a workspace whose seats were all archived showed no session count at all —
  the same way a genuinely empty one does. Choosing Delete Workspace… from that
  row then warned you about deleting the sessions the label had just implied
  were not there. Rows now count both, naming the running subset when the two
  differ ("3 sessions (1 running)"), and the delete confirmation counts both
  populations at click time rather than reusing a number captured when the menu
  was built — a tray menu can sit open for minutes.

- **The cache-bust inspector opens in about a second instead of sixteen.**
  Vendored wirescope v0.6.48, which decides each turn's verdict from the billing
  receipts it already has rather than re-reading every request body, and leaves
  the per-turn detail out of the response unless something asks for it. The
  popover shows the same numbers; it just stops downloading five megabytes to
  render them. The session navigator's turn view got the same treatment and is
  now roughly eight times faster.

## 5.3.0 — 2026-08-08 — a switch the serving box can actually reach

- **Terminal sharing moved to Settings, and now works on a box with no peers of
  its own.** The switch that lets a peer open a terminal on your machine used to
  live on each peer's info popover — but the thing it controls is one box-wide
  capability, not a per-peer permission, so a box that only *serves* (a server
  deployment with nothing dialled out from it) had no peer row to put the
  checkbox on and could never turn it on at all. That was the reported symptom:
  the peer's sessions show up, bash sessions open fine, and the Terminal tab
  never appears.

  It is now a single checkbox in **Settings ▸ Phone access ▸ Terminal sharing**,
  beside the other things this box serves. If any peer had it ticked before, the
  box keeps serving; if none did, it stays off — an upgrade never switches this
  on or off for you. The "sharing is on" indicator moved with it, from the peer
  row to the sidebar header, so it is still on screen without opening anything.

  Settings now also says what the switch actually exposes: a peer does not get a
  shell of its own, it attaches to the same drawer shell your Terminal tab
  shows, is handed its scrollback, and can type into it while you are. Turning
  it off still closes any remote shell already open.

## 5.2.0 — 2026-08-08 — your terminal, on your terms

- **The terminal reporting checkbox is now three choices.** It used to decide
  two unrelated things at once: whether the agent could run a command in your
  Terminal tab at all, and whether it was told about every command *you* ran
  there. Wanting the first without the second — let it run something when you
  ask, but stop narrating your own work — was not expressible, so the only way
  to stop the stream was to switch the whole feature off.

  In Settings the choices are now **Off** (no marks; the agent cannot run a
  command there either, since it would never learn one had finished), **Only
  what the agent asks for**, and **Everything I run too**. Existing setups keep
  what they had: the box ticked becomes "everything", unticked becomes "off".
  Nothing is switched on for you.

- **Switching the stream off now takes effect at once, and takes your queued
  commands with it.** Reports wait for your next message rather than
  interrupting the agent, so switching off used to leave the last few commands
  sitting in the queue — and the next thing you typed sent them anyway. Those
  pending reports are now discarded, and the change applies to terminals
  already open rather than the next one. Reports already merged into a
  conversation cannot be recalled, and Settings says so.

  Also stated plainly there: terminal reports are sent **verbatim** — a command
  line carrying a token, a password in a URL or an `Authorization` header goes
  as written. The redaction mentioned for panel selections applies to that
  feature only, which the wording no longer leaves ambiguous.

- **A terminal command whose result the shell could not label is no longer
  discarded.** Running `[agent:term exec] pwd` twice in a row answered "finished,
  but the shell did not report which command ran" — with no exit code and no
  output — even though both had been captured correctly. Bash declines to add a
  repeated command to its history, and Clodex read the unchanged history number
  as "we do not know what this was" and threw the whole answer away. Since a
  stock Ubuntu sets `HISTCONTROL=ignoreboth`, this hit every repeated command on
  a Linux box, including the very first command in a new terminal when the same
  one was the last thing run in the previous one.

  An agent that asked for a command now gets its exit code and its output back,
  under the command it sent. Where the shell genuinely did not confirm what ran,
  the answer says the name is *assumed* rather than reported, and warns that if
  the operator ran something at that moment the output may be theirs — so the
  agent can tell a confirmed result from an inferred one.

- **More commands are reported by name on Linux terminals.** Where the shell
  skipped a history entry only because the command repeated one, Clodex can now
  say what ran instead of reporting it unnamed. Where a command was kept out of
  the history on purpose, it stays unnamed, deliberately — guessing there would
  attach an unrelated command's name to output the operator meant to keep out of
  the record. That covers a shell with history switched off, a command typed with
  a leading space on a shell set up to skip those, and any shell with a
  `HISTIGNORE` pattern list, where there is no way to tell whether a given
  command was one of the skipped ones.

## 5.1.1 — 2026-08-07

- **Fixed the documented syntax for running a command in your terminal tab.**
  The help text told agents to write `[agent:term exec <command>]`, with the
  command inside the brackets. That form has never worked: the command belongs
  *after* the closing bracket, as `[agent:term exec] pwd`. An agent following
  the instructions literally ran no command and was told only that the intent
  was unrecognized. The help now shows the working form, and its own prose no
  longer contradicts it.

  Only agents granted the terminal intent ever saw the wrong line, so most
  sessions were never affected. Those that were get the correction as a protocol
  diff on their next turn rather than a rewritten prompt.

- **A mistyped `[agent:term …]` now says what the right form is.** Agents that
  get the brackets wrong were told only that the intent was unrecognized, next
  to a list of valid intents that included `term` — which reads as "the verb was
  fine" and sends them hunting for the wrong problem. The bounce now names the
  correct form for that specific mistake. It never guesses at the command and
  never runs one: it explains and refuses.

- **Writing a terminal command no longer breaks when the agent keeps talking.**
  A command ended at the closing bracket in the documentation but not in the
  code: whatever the agent wrote on the lines below was pulled into the command,
  which was then refused for spanning multiple lines. So a correctly written
  command failed because of the sentence after it, and the agent had to know to
  close it with `[agent:end]`. The command now ends where its line ends, as the
  instructions always said. A trailing `[agent:end]` is still accepted and does
  nothing.

  One form stops working: putting the command on the line *below* the bracket.
  That was never in the agent instructions — only in an error message you saw
  after already getting it wrong — and it now produces a refusal naming the
  form that works.

## 5.1.0 — 2026-08-07 — Terminals reach further, and a lost message finally arrives

- **The "Clodex is back" notice now actually reaches the agent that asked for
  the reboot.** An agent that restarts Clodex makes itself inert in the process,
  so it gets told when the app is running again. That notice has existed for a
  while and had never once been delivered — seven restarts, seven log lines
  saying it was handled, nothing arriving.

  The cause was a promise being mistaken for a receipt. The notice was handed to
  the message store for the restarted agent and then deleted from disk in the
  same breath, as though handing it over were the same as it landing. It isn't:
  the agent's CLI is still redrawing a long conversation at that moment, and a
  message delivered into that window can vanish with no copy left anywhere. Now
  the notice is kept until the agent demonstrably takes a turn, and re-offered
  in the meantime — twice, spaced to clear the startup window, then given up on.
  Worst case you see the same one-line notice twice; it carries its own
  timestamp, so a late duplicate reads as harmless. Notices older than 7 days
  are still dropped rather than delivered.

  To be plain about what this is: nothing in the stack can confirm a message was
  received, so this is a bounded retry, not a guarantee. It is labelled that way
  in the code too, because reading "handed over" as "delivered" is the exact
  mistake that hid this for seven restarts.

- **Deliveries that go missing now say so.** Several paths could claim a queued
  message off disk and then fail to deliver it, leaving no trace in the log —
  which is why the bug above survived as long as it did. Those paths now record
  when a claim comes up empty. This is diagnostic only; nothing changes about
  what gets delivered.

- **`[agent:term exec]` works on bash now, not just zsh.** Until now an agent
  asking to run something in your terminal was refused outright unless your
  shell was zsh — bash could be typed into, but nothing could tell the agent
  what a command had printed or what it exited with, so the feature declined
  rather than run something blind. bash is the default on most Linux
  distributions, so that was a large share of people getting nothing.

  It needs **bash 4.4 or newer**, and the reason is worth stating because macOS
  is the awkward case: Apple still ships bash **3.2** as `/bin/bash`, which
  lacks the hook this relies on. If that is your `$SHELL`, the agent's refusal
  now tells you the version you have and the version you need rather than
  suggesting you switch to zsh. A newer bash from Homebrew works.

  One honest caveat. Reporting requires us to start bash with our own startup
  file, and bash refuses to combine that with being a login shell — the two are
  mutually exclusive, unlike zsh where they are not. So the terminal tab
  *reconstructs* what a login shell reads: `/etc/profile` first, then the first
  of `~/.bash_profile`, `~/.bash_login` or `~/.profile` that exists, exactly as
  bash itself would. Your PATH and aliases come through. What differs is that
  `shopt -q login_shell` answers false, so a startup file that branches on it
  takes the other path. We would rather tell you that than fake the flag. As
  always, nothing under your home directory is written or modified, and if any
  of this cannot be done the terminal opens as an ordinary shell with reporting
  switched off — never a broken one.

- **The drawer's terminal now works over the web too.** 5.0.0 said the term tab
  exists only in the desktop app; that has changed, and the reason it changed is
  that the restriction never bought anything. A Clodex reached over the web can
  already open a session of type *bash*, which is a login shell on that same
  machine started by that same person — so refusing the drawer's terminal
  refused a tab, not a capability. The two doors now agree.

  Attaching from a browser gives you **the same shell the desktop drawer has**,
  not a second one: one process per window and seat, and a tab that joins it is
  handed the scrollback so far, exactly as re-opening the drawer on the desktop
  is. That is deliberate — the alternative, a blank pane on a live shell, hides
  a half-typed line or an open pager rather than protecting anything, since the
  history in question is your own and the machine is the one you are already
  signed in to.

  Two things deliberately did *not* change. The **ctl console** stays
  desktop-only: it runs clodexctl verbs, which is a different question from a
  shell. And a terminal **on a peered machine** stays desktop-only too — that
  one reaches a third box, which nothing else on the web surface can do.

## 5.0.0 — 2026-08-07 — The drawer grows up, and terminals get shared

- **Text you select in the drawer can ride along to the agent.** Off by default,
  behind its own preference. With it on, highlighting text in any drawer tab —
  the terminal, the ctl console, the activity feed — offers it to the active
  session, and there are two gestures with two different meanings. *Selecting*
  is ephemeral: it rides the next request only, is never cached, expires on its
  own, and is gone whether the agent used it or not. *Copy* is deliberate and
  permanent: it lands in the session's transcript, where the agent can refer
  back to it for the rest of the conversation. The split is deliberate — a
  highlight is a glance, a copy is a decision — and this is separate from the
  memory hints, which offer an agent things it wrote itself; this forwards what
  *you* highlighted, which is a different consent decision and so has its own
  switch.

  Copy works from every drawer tab now, not just the console, and it takes your
  selection rather than the whole pane — selecting a few lines in a 200-block
  console and pressing Copy used to overwrite the clipboard with all of it, and
  you only found out when you pasted. It also tells you what it copied, with a
  byte count, since a clipboard write can fail silently and look exactly like
  one that worked.

  A **📋** button in the drawer header shows what is actually riding your next
  message: the selection, anything queued, and the memory hints sharing the same
  block. It deliberately reports what the proxy holds and what Clodex believes
  *separately* instead of reconciling them into one answer — during development
  the two disagreed, with text on the wire while the status line said nothing
  was armed, and an inspector built on the same belief as the status line would
  have repeated that with more authority.

- **The status bar moved to the bottom of the window**, below the drawer instead
  of above it. It had been colliding with a tall drawer and getting painted over.

- **The ticket board shows the newest tickets first.** It used to sort
  quietest-first to surface stalls by position, but a stalled ticket already
  announces itself, so the ordering only meant the ticket you just filed landed
  at the bottom of a growing board.

- **`ctx` commands work without the prefix in the ctl console.** `list` does
  what `ctx list` does, in a pane whose status line already shows which context
  you are in. Real verbs always win, so nothing is shadowed.

- **`ListAgents` is now in the tool list**, so it can be turned off per session
  like the rest. Anthropic added it to the CLI; until it was listed here,
  unticking it would have had no effect, because a tool Clodex doesn't know
  about can't be put on a session's deny list.

- **A Terminal tab for a peer's session — a real shell on their machine.** Off
  by default, and the machine that would host the shell is the one that decides:
  tick "Allow terminal sharing" on a peer in its info popover. Until someone
  ticks it, a peer session's Terminal tab simply says the other box has not
  enabled it. With it on, the tab works the way the local one does — you type,
  you see output, resizing follows your window.

  It is the *same* shell the operator of that machine sees in their own Terminal
  tab for that session, not a second private one. That is deliberate: a shell
  running on someone's machine that they cannot see is the thing to avoid, and
  sharing the terminal makes their view of it impossible to lose. Closing your
  tab detaches your view and leaves their shell alone.

  The grant is visible while it lasts, not just at the moment you give it: the
  peer's header carries a marker for as long as terminal sharing is on, and both
  machines log the opening and the closing to the IPC log. Turning it off closes
  any shell already open, immediately, and the other end is told it was revoked
  rather than being left to think the network dropped.

  Separately from the grant, the session in your sidebar is marked for as long
  as someone is actually watching its terminal, and the mark clears when they
  leave — including when their connection simply drops. Opening the shared
  terminal starts the shell if it wasn't running, so a peer can be in a shell on
  your machine with no tab open for it on your screen; this is the marker that
  says so. Reconnects of a viewer who was already there stay quiet in the log,
  so a flaky link doesn't bury the openings that matter.

  Alongside the per-session mark there is a standing notice at the bottom of the
  sidebar whenever anyone is in one of your terminals, naming the session. The
  mark rides a session row, and a row is not always there to ride — you might
  have archived the session, filtered it out of the list, or be looking at a
  different workspace. The notice doesn't depend on any of that. Killing or
  archiving a session also ends the peer's view of its terminal, told to them as
  a close rather than a dropped connection; the shell itself keeps running,
  since it's yours.

  That mark is a precondition, not a decoration: keystrokes and resizes from a
  peer are refused unless that peer's box has the terminal open, so there is no
  way to type into one of your shells without the marker being on. And if you
  close the window a shared shell belongs to, the peer watching it is told the
  terminal was closed rather than being left with a pane that has quietly
  stopped — after which the peer cannot start a new one there either. Sessions
  outlive their window, so without that a peer could open a shell in a workspace
  you had closed, and every surface that would tell you — the mark, the tab, the
  log row — lives in the window that isn't there.

  On your side of a peer's terminal, if their box goes offline or they withdraw
  the grant while you have the tab open, the pane says so instead of going
  quietly inert.

  One thing worth being clear about, because the checkbox sits next to a
  particular peer: the switch is per peer as a *record of what you intended*, but
  what it turns on is a capability of your machine's wire. Clodex's peer wire has
  no cryptographic caller identity — it binds to loopback and the SSH tunnel is
  the boundary — so anyone who can reach that tunnel can use the capability while
  it is on. Treat it as "terminal sharing is on for this box", and turn it off
  when you are done.

- **Security fix: plugins could write files and run destructive git operations
  from the browser client.** When you serve Clodex to a browser, that connection
  is deliberately denied some of the sharper desktop capabilities. Plugin
  methods slipped past that line: an authenticated browser session could call
  *any* method of *any* loaded plugin, which for the built-in Workbench meant
  writing arbitrary files, committing, discarding changes, checking out
  branches, pushing, and creating or removing worktrees in any session's
  directory. Those now refuse from the browser and work only in the desktop app;
  reads — the file tree, file contents, `git status`, diffs, branch and worktree
  listings — are unaffected, so the browser Workbench still shows you everything
  it did before.

  This covers plugins only. Clodex's own file editing and session controls are
  unchanged and still reachable from a browser, so the browser surface remains
  a privileged one: only give the address and token to someone you would hand
  the machine to.

  Plugins now say which of their methods a browser may call, and the default is
  none. A third-party plugin with a browser-facing UI needs one line in its
  manifest to keep working there; the built-in plugins are already updated. If
  you only ever use the desktop app, nothing changes.

- **The agent can run a command in the terminal you are watching.** Off by
  default, and granted per session: tick "Run commands in the seat's terminal"
  in the session's intents list. With it on, the agent can type one command into
  its own Terminal tab — you see it run, in your shell, with your aliases and
  your history — and gets the output back. It is for the moment you hand a
  debugging session over but still want to watch: the agent drives, the terminal
  is still yours.

  The safeguards are the interesting part. It only ever reaches the terminal of
  the session that asked, never yours or another session's. It refuses rather
  than guesses: if the tab is not open, if something is already running in it, if
  a full-screen program like an editor or a pager has the terminal, or if the
  command is anything other than a single line, the agent is told why and nothing
  is typed. It never opens a terminal on your screen by itself. And it always
  gets an answer — if you Ctrl-C the command, close the tab, or the command is
  still going after two minutes, the agent is told that instead of waiting
  forever. A command that outruns the two minutes is *not* cancelled; it keeps
  running and its output arrives when it finishes.

  Two things it is careful about, both cases where the terminal is yours and the
  agent arrived mid-thought. If you had half a command typed at the prompt, that
  line is abandoned first — the same Ctrl-C you would press yourself — so your
  fragment can never end up joined onto the agent's command and run, whichever
  keybindings you use. And if you started something a fraction of a
  second before the agent's command arrived, the agent is told the terminal
  reported a *different* command finishing rather than being handed your result
  as if it were its own.

  The command itself must be plain text: anything invisible in it — a control
  character, a zero-width space, a right-to-left override — is refused rather
  than quietly removed, because the whole point is that the line you watch is the
  line that runs.

  Reporting must be on for this to work, since it is the same completion marks
  that carry the result back. If it is off, or your shell is not zsh, or the tab
  was opened before you turned reporting on, the agent is told which of those it
  is rather than running the command blind.

- **The agent can see what you run in its terminal.** Off by default;
  Preferences → "Report the commands I run in a session's terminal". With it on,
  each command you run in a session's Terminal tab is reported to that session's
  agent: the command line and its exit code, plus the tail of the output when it
  failed. A command that succeeded sends its line alone — a build that prints
  four thousand lines and works is not news. Reports ride along with your next
  message rather than interrupting, so they cost nothing until you say something.
  Nothing is sent for the shared terminal when no session is selected.

  This works by adding a small generated startup file to the terminal's shell so
  it can mark where each command begins and ends (the OSC 133 convention iTerm2
  and VSCode use). Your own `.zshrc` is sourced normally and is never modified.
  Requires zsh; another shell simply gets an ordinary terminal with no reporting.

- **The Terminal tab now hides itself where it made no sense.** A bash session is
  already a shell, so the drawer offered it a second, unrelated one. Worse, a
  peered session showed a terminal running on *your* box rather than the peer's —
  and every peer session in a workspace was quietly sharing that one shell. The
  tab now appears only for sessions it can actually serve. A terminal on the peer
  itself is a separate feature and is not in this release.

- **Each session gets its own terminal.** The drawer's Terminal tab used to be
  one shell per window, so switching sessions left you in the previous one's
  shell and directory. Every session now has its own, opening in its own working
  directory and keeping its own scrollback, and switching sessions switches
  shells. A session's shell ends when the session is deleted.

- **The drawer can be made taller.** A **⇕** button in the drawer header swaps
  the proportions — the drawer takes about 70% of the window and the session
  terminal keeps the rest, which is enough room to actually debug in the
  terminal or clodexctl tabs. It deliberately stops short of full screen: the
  session terminal stays visible, since watching an agent react to what you
  just typed is the point. The setting is remembered per window, and collapsing
  a tall drawer still collapses it — the height comes back on the next expand.

- **The bottom drawer is now a tab host.** It used to be the IPC log and
  nothing else; it now owns a tab strip with per-tab unread badges, and the IPC
  log is simply the first tab. Everything about the old drawer still works the
  same way — the same toggle, the same menu item, the same export and clear
  buttons — but there is now somewhere for the activity feed, a clodexctl
  console and a terminal to live. Those arrive next.

- **Subagent activity is now a drawer tab, and it stays put.** Clicking a
  subagent row used to open a popover that vanished the moment you clicked
  anywhere else, taking everything it had collected with it. That popover is
  gone; the drawer's new **Activity** tab holds a chip per subagent across the
  window's sessions, and the feed you select keeps accumulating while you switch
  sessions, look away, or the subagent finishes. Aged-out subagents keep their
  chip for as long as there is history behind it. The tab costs nothing while it
  is hidden or the drawer is collapsed — the chips ride telemetry that already
  arrives, and the one feed poll runs only for the feed you are looking at.
  It is honest about the lag it has: the feed updates at turn boundaries, the
  footer says so, and it tells you how long ago the last turn landed rather
  than pretending to be live.

- **The activity feed now shows every subagent turn, not one in five.** It read
  its turns from wirescope, which keeps only the most recent one per subagent
  and replaces it on the next request — so a subagent working faster than the
  poll had most of its work silently dropped, and what you did see was already
  a turn behind. Clodex sits in front of wirescope on the same connection, so
  those turns were crossing our own process the whole time; the feed now reads
  them there and keeps them. Turns that happen between two polls queue up
  instead of disappearing, which means nothing is lost while you are looking at
  another tab. If a very long-running subagent overflows the history we keep,
  the feed says so at the top rather than quietly closing the gap.

- **Feed rows say what a tool did, not just which tool ran.** A busy subagent
  read `Bash Bash Read Bash Bash` — every row true and the column as a whole
  useless. Each row now carries the argument that identifies the call: the
  command for `Bash`, the pattern for `Grep` and `Glob`, the path for a file
  tool, the description for a spawned `Task`. Snippets are trimmed to their
  first line and capped, so a heredoc or a multi-line script stays one row.
  This costs nothing extra on the wire: the arguments were already streaming
  past the collector that watches which files get touched, and it now keeps
  the part it was throwing away.

- **The feed shows what a subagent was thinking, not just what it did.** A
  reasoning block used to be dropped on the wire, so the feed could show a tool
  call and the sentence after it but never the thinking that led there. Turns
  now carry their reasoning as its own field, shown above the tools it explains
  and clamped to a few lines so the feed stays scannable. It is kept strictly
  separate from the turn's visible text on purpose: that text is what Clodex
  scans for `[agent:...]` commands, and an agent that merely reasons about
  sending a message must never be treated as having sent one.

- **The drawer has a clodexctl console.** A new **ctl** tab runs `clodexctl`
  against your contexts without leaving the app or opening a terminal —
  `sessions`, `run`, `exec`, `send`, `spawn`, `restart`, `logs`, `query`,
  `skills`, `args`, and the whole `ctx` family. Each command and its output stay
  together as one block, so Copy gives you a transcript rather than a flattened
  blob, and ↑/↓ walks your history. The connection stays warm between commands
  instead of re-dialing each time. Bearer tokens are stripped from every block
  including error output, and `ctx list` masks them the way `ctx show` always
  has. A **?** button lists the verbs that actually run here, derived from the
  console's own allowlist rather than a copy that could drift from it, and
  `help` / `<verb> --help` work as they do in the terminal — including for the
  verbs the console will not run, so asking why `attach` is refused gets you the
  verb's documentation rather than a second refusal.

  What it will not run is what a block cannot hold: `attach` and `logs
  --follow` are live streams, `deploy`/`upgrade`/`web` and friends are long
  children or servers, and `kill` and `restart-app` are irreversible acts whose
  confirmation prompt has nowhere to appear in a one-line input. The Terminal
  tab next door runs all of them. The console exists only in the desktop app: a
  Clodex reached over the web has no such channel registered at all.

- **The drawer has a terminal.** A **term** tab with a real login shell, one per
  window, opening in the directory your sessions in that window already work in.
  It starts the first time you look at it, not at launch, and keeps its
  scrollback while you switch tabs or collapse the drawer. Closing the window
  closes its shell. Like the ctl console, it exists only in the desktop app —
  there is no such channel on a Clodex reached over the web. It starts out yours
  alone; the two ways an agent can reach a terminal both arrived later in this
  release, and both are off until you turn them on.

## 4.15.0 — 2026-08-05 — Infra paths, and a review that arrives

- **Terraform and HCL paths in the terminal are now clickable.** The link
  scanner matches by extension — an allowlist, so ordinary prose stays inert —
  and it had no infrastructure languages in it at all, which left
  `modules/vpc/main.tf:42` as dead text. Adds `.tf`, `.tfvars`, `.tfstate` and
  `.hcl`. State files are included: they often hold secrets, but an agent
  working in your tree can already edit one, so hiding the viewer was never the
  thing protecting it.

- **A review no longer goes missing when the reviewer seat is brand new.** The
  scope is handed to a seat that has not taken its first turn yet, and only one
  event could deliver it; when that event did not fire, the review sat unread
  on disk forever while the seat looked alive and idle. There is now a second,
  independent path that delivers it, so a review that is waiting always lands.

- **A reviewer template's thinking-strip setting now actually applies.** Saving
  a strip level on the reviewer template had no effect on the seats that
  `[agent:team-review]` spawns — they ran unstripped whatever the template
  said, and nothing about the running seat showed it. The level is read from
  the template and applied to the seat.

- **The reviewer is told it has no shell.** Its tools are Read, Grep and Glob;
  there is no Bash, so `git diff` and friends were never available to it.
  Across 65 captured reviews, reaching for them anyway was the most common
  wasted round trip — each one re-bills the whole review context and returns
  nothing. It is also now told to issue independent reads together, since a
  review's cost tracks the number of requests, not the number of files.

- **The sidebar's PR chip no longer disappears thirty seconds after launch.** It
  painted at boot and then vanished for the life of the window: the cheap
  refresh that runs every 30s omits the git and gh work, and the renderer could
  not tell "this refresh didn't ask" from "the answer is none". Refreshes now
  say which questions they asked, so a cheap one can neither overwrite nor be
  believed about an expensive one's answer.

- **Revoking a plugin's access to a session now takes effect immediately.** The
  badges and menu entries it had painted used to stay up for the life of the
  window, because the sidebar refresh could not say "this session grants
  nothing" in a way the renderer could tell apart from "this refresh didn't
  ask".

- **Plugins can now read what an agent says.** A session-scoped plugin granted
  turn text receives each turn as the agent writes it — the capability that
  makes turn archivers, cross-session search and standup writers possible,
  where before a plugin could see a session's name and status but not one word
  of its work. The grant is per session and defaults off, and a plugin granted
  only tool inputs or thinking does not receive turn text: the capabilities are
  separate because they carry different risk. Nothing bundled uses this yet.

- **Plugins can now be scoped to individual sessions.** A plugin whose manifest
  says `"scope": "session"` is invisible to every session that has not granted
  it — absent from that session's intent checklist and prompt, not listed and
  refused. Grants are per capability (turn text, thinking blocks, tool inputs),
  each defaulting off, edited in the Intents popover's new Plugin Access block.
  Nothing shipped uses this yet: all four bundled plugins declare no scope and
  behave exactly as before. Scope means visibility, not isolation — intent verbs
  still share one global namespace.

- **The file popover's Diff tab now has line numbers**, the way the CLI shows
  them: additions and context numbered in the new file, deletions in the old,
  restarting at each hunk. The code column lines up with the File tab's gutter,
  so switching tabs on the same file no longer shifts everything sideways.

- **A session can now be spawned with the wire off.** New "Wire off" checkbox
  under Other options: the seat launches with no `ANTHROPIC_BASE_URL` at all —
  no Clodex tee and no API proxy. This is what Anthropic's remote access needs
  (attaching to a running session from the phone app refuses to work when that
  variable is set), so a wire-off seat can be reached from your phone and still
  drive the rest of the fleet through intents, which come from the transcript
  and are unaffected. The cost is the wire-only features: cache warmth, wire
  telemetry and protocol-accurate activity all go quiet, so wire-off rows carry
  a `⊘` in the sidebar rather than looking merely idle. The file list a session
  has touched still works — it is read from the transcript — but edits stop
  being attributed to the subagent that made them.
  Context %, tokens and cost still show — those come from the CLI's own status
  hook. The setting is remembered, so a restart, a restore or a template spawn
  all come back wire-off.

## 4.14.0 — 2026-08-04 — Every path in the terminal is a door

- **File paths in the terminal are now clickable.** When an agent mentions
  `renderer/lib/format.js:71`, clicking it opens that file in the peek modal,
  scrolled to line 71 and highlighted. The CLI is not involved and needs no
  support for this — Clodex scans the text it has already rendered. Paths are
  matched by shape, so a click on something that only looks like a path tells
  you it could not be found rather than doing nothing. Truncated paths are
  recovered by matching against the files that session has touched; a path that
  matches two of them is refused rather than guessed at. A leading `@` — the
  CLI's own "load this file" syntax — is understood, while a real path that
  starts with one (`node_modules/@babel/…`) still resolves normally.
- **The line numbers an edit prints are clickable too.** When a tool call shows
  its gutter under `Update(file.js)`, clicking a number opens that file at that
  line — the numbers name a line but not a file, so Clodex reads the file from
  the header above them. A number only links when it is part of an unbroken
  gutter under such a header, so numbers in ordinary output stay inert.
- **The file peek can be dragged by its title bar**, so it can be moved off
  whatever it is covering instead of only resized. A fresh open re-centres it;
  following a path or stepping back leaves it where you put it.
- **The File view shows line numbers**, and paths inside a viewed file are
  clickable too — following one keeps a back arrow to where you came from.
  A relative path resolves against the file it appears in first, so
  `../lib/format.js` means what it means to that file.
- **A file can now be edited in the peek.** An Edit tab next to Diff and File,
  with Cmd+S, a dirty marker, and a prompt before discarding unsaved changes.
  Editing is confined to the session's own directory and refuses a file that
  changed on disk since you opened it, so an agent still working in that file
  cannot have its edit silently overwritten. Files too large to load whole are
  not editable — saving one would discard everything past the display limit.
  Sessions running on a peer machine are viewable but not editable.
- **A session listing that ignored workspace boundaries has been removed.** The
  `session:listAll` IPC channel returned every session in every workspace. No
  client ever called it — the tray, the one thing it was written for, reads the
  same data in-process — but the browser frontend dispatches any registered
  channel by name, so an authenticated connection bound to a single workspace
  could have used it to list all of them. Deleted, along with the note in the
  architecture docs that wrongly described it as feeding the tray. A new test
  now fails if any IPC handler is registered without appearing in the API
  contract, which is how this one stayed unnoticed.
- **You can now file a ticket for later without starting it.**
  `[agent:task add <role>] <spec>` dispatches immediately — it delivers the spec
  to the seat the moment it is idle. Writing "BACKLOG, do not start" at the top
  of the ticket did nothing, because nothing reads the body; only the worker's
  own reading of that first line ever stopped it. Add `park` —
  `[agent:task add park <role>] <spec>` — and the assignee is recorded while the
  spec stays undelivered. A parked ticket is skipped by the queue, never replayed
  to a restarted seat, and exempt from the stall watchdog, so it also stops
  making real work wait behind it. `[agent:task assign <id> <role>]` releases it
  and sends the spec; `[agent:task park <id>]` parks or unparks one already open,
  so changing your mind no longer means cancelling and refiling. Both listings
  and the ticket board mark parked rows.

- **A seat's shell now sees the same Clodex root the app does.** The helper
  scripts — the team roster, the monitor, the task ledger — find their data
  through `CLODEX_HOME`. Commands you fire with `[agent:exec …]` were already
  pointed at the app's own root, but the same script run by hand from a seat's
  terminal inherited whatever the app happened to be launched with, so the two
  routes could read different trees and disagree about who is on the team. Every
  session now starts with that variable set to the app's root, which closes the
  split. The consequence worth knowing: setting `CLODEX_HOME` yourself in a
  session's environment no longer has any effect — it is overridden, the same way
  `TERM` always has been. Nothing else in that environment changes.

- **A session can now be told to skip wirescope's spawn-directive block.** Set
  `CLODEX_SPAWNER_HINT=off` in a session's environment and the proxy stops
  adding the `[wirescope]` block — the documentation of how to spawn subagents —
  to that seat's system prompt. It is worth doing for a seat that will never
  spawn one, since the block otherwise rides along on every request it makes.
  `=on` is the opposite, for a port where the block is off by default; anything
  else, including leaving the variable unset, changes nothing. The cold reviewer
  seat already skipped the block because it holds no spawning tools, so nothing
  about it changes here; what is new is that the switch is available to any
  session rather than being wired into one internal code path.

- **A rejected ticket command no longer eats what you wrote.** Fire
  `[agent:task done]` at a ticket someone already closed, or `[agent:task add]`
  from a seat that is not the lead, and the report or spec you just composed used
  to vanish with the error — it existed only in that turn, and nothing had kept a
  copy. Now every rejection saves the body first and the error tells you where it
  went, so you can recover it instead of rewriting it. If the save itself fails
  the error says that plainly rather than naming a file that is not there, and
  because the message directory is swept after thirty minutes the reply tells you
  that too. This happened twice in one night to agents working on Clodex itself,
  once losing a review verdict.

- **Clodex no longer records a message as sent while it is still queued.** Text
  bound for a session waits for a safe moment — the seat has to be idle, not
  mid-draft, not paused on a permission dialog — and that wait can run to
  minutes. The internal call that queues it, though, answered "delivered" the
  instant it accepted the bytes, so anything Clodex wrote down on the strength of
  that answer was recording a write that had not happened yet. If the app quit
  during the wait, the record said the message went out and the message was gone.
  The affected spots each hold something you would notice missing: parked mail
  waiting on a restart, a team's roster introduction, and the stall alarm that
  tells a lead one of its agents has gone quiet. They now wait for the write
  itself. The alarm additionally checks that the stall it is reporting is still
  the one happening — an agent that speaks up while the alarm is queued ends the
  stall, and the old code would have quietly disarmed the next one.

- **Turning an intent off no longer destroys what an agent wrote with it.** If a
  session is not allowed to send direct messages, and it composes one anyway, the
  refusal used to arrive with the message already gone. The bounce now explains
  that the capability is off for that seat, that retrying will fail the same way,
  and that only you can change it — from Edit Session → Intents. Four verbs also
  save the body first and tell the agent where it went: direct messages, inbox
  notes, reminders, and memory writes, the ones whose payload is composed prose
  that took a turn to write. A refused compact does not, because its note is still
  sitting in the context it was written for; a refused exec does not, because its
  arguments mean nothing without the command. Anything else says plainly that the
  body was lost rather than pretending otherwise. Saving is capped per seat and
  per verb so a session that has not learned the setting cannot fill the message
  directory by retrying every turn.

- **`[agent:context reload]` no longer strips a session's environment.** Reload
  respawns the CLI in place, and it was dropping every environment variable the
  session had been given. The loss outlived the reload: the respawn rewrote the
  session's saved record without them, so the variables were gone from every
  later resume as well, not just the running process. A session that reloaded
  once came back subtly different and stayed that way.

- **Team task artifacts are written outside your repository.** A team's working
  notes — specs, journals, design documents — live under
  `~/.clodex/projects/<project>-<hash>/tasks/`, never in the project being worked
  on. The directory is named for the project so it can be browsed by hand, and
  the hash is taken from its resolved path, so two checkouts that happen to share
  a folder name do not quietly share one artifact directory.
- **A restarted agent is told what it was working on.** A ticket's instructions
  used to reach a seat exactly once, when it was assigned. If that seat then
  crashed, cleared, or reloaded, it came back with no idea what its job was, and
  nothing ever told it again — from the board the ticket still looked assigned and
  in progress. Open tickets are now re-delivered when the agent comes back up, at
  the moment it can actually receive them, which is a different moment for Claude
  and Codex sessions. Only tickets belonging to that specific agent are replayed.

## 4.13.0 — 2026-08-04

- **Every sidebar session has an ⓘ button now.** Hover a row, click the ⓘ, and
  you get what Clodex already knew but had nowhere to say: how many times this
  conversation has been compacted and how much context those compacts threw
  away, turns and API requests, how big the transcript has grown, and the cost —
  in all four of its scopes, each labelled, because they are genuinely different
  numbers. Spend since the last compact, spend since the CLI process started,
  spend on this whole conversation, and **spend by this agent across every
  conversation it has ever held**, which only ever goes up: a /clear starts a
  fresh conversation but does not reset the seat's lifetime total. Where the
  older records have aged out of the ledger, the panel says how many it still
  has rather than presenting a short total as complete. Reading it costs
  nothing until you click — the transcript scan runs on demand, not on the
  poll.
- **Preferences is seven collapsible groups instead of one long scroll.** Every
  setting was expanded at once, so finding one meant scrolling past eight others
  and their explanations. Groups now start collapsed, each with a one-line
  summary of what is inside, and the ones you open are remembered. The settings
  themselves were regrouped rather than just folded: the two statusline sections
  are one "Statusline" group, and default tools and Claude MCP — both of which
  only affect sessions you create from now on — are one "New session defaults"
  group that says so once instead of twice. Traffic optimization now names
  wirescope as its first entry, since the transcript bake and the memory hints
  under it are things wirescope does — none of them exist without it, and the
  dialog never said so. Nothing moved out of the dialog and nothing changed what
  it does; a collapsed group still saves exactly as before.
- **Turning off traffic optimization now actually stops contextual hints.**
  Sessions already running kept the proxy address they were given when they
  started, so unticking the setting stopped wirescope but left those sessions
  still matching your drafts against memory and posting hints at a port with
  nothing on it. Each failed post also held that session's incoming messages for
  up to 30 seconds, so a DM sent right after you changed the setting arrived
  late. Sessions you routed to a proxy explicitly are unaffected — they keep
  their hints, as they always should have.
- **Fixed: a restarted proxy stopped being recognized as Clodex's own** —
  which showed up as Preferences saying "not running" next to a proxy that
  plainly was, no Restart button, and a vendored wirescope update that never
  got picked up no matter how many times you relaunched. Clodex identifies the
  proxy it started by a small pid file, and on a restart the outgoing process
  deleted the incoming one's copy on its way out. Everything downstream reads
  that file, so one missing byte turned a managed proxy into an unmanaged one.
  Recovering meant killing the process by hand. If you are on a proxy that
  reads "not running", it will re-adopt itself the next time it restarts.
- **A proxy Clodex lost track of now finds its way back.** The bug above left
  some proxies already orphaned, and nothing recovered them: Preferences kept
  saying "not running", the Restart button stayed hidden, and a vendored update
  was never picked up no matter how many times you relaunched. Clodex now
  re-adopts a proxy on the expected port only when it carries a private setting
  that Clodex itself sets at launch and nothing else supplies. A proxy you
  started by hand is left alone even when it runs from the same directory, and
  so is one belonging to another Clodex install on the same machine — neither is
  ever stopped or restarted by this one.
- **Two test runs can no longer wedge each other** (contributors only). Parts
  of the suite bind real ports, so two at once deadlock — both sit at 0% CPU
  and neither finishes, which looks exactly like a slow suite. `npm test` did
  not take the lock the digest path has always used, so the most obvious
  command in the repo walked past the guard; a stray run had been stuck for
  over thirteen hours. It now refuses immediately, naming the process holding
  the lock and how to clear it.
- **An agent now reaches for the tools you gave it.** Agents were told which
  commands you had granted them and how to call them, but not that those were
  the intended way to do the job — so they noticed the command and then wrote
  the equivalent shell line by hand, which is slower, noisier, and what the
  command existed to avoid. A team lead was also being shown its reviewer in a
  way that read like an ordinary helper, so it built its own instead of using
  the review channel that reports back to you. Both now say plainly what they
  are for and when to use them.
- **An agent's lifetime spend now survives a restart, and Opus 5 turns are no
  longer free.** The ⓘ panel's fourth number — everything this agent has ever
  spent — is the one that only goes up, and it was being reset: restarting a
  session dropped the list of conversations it was summed from, so "all time"
  quietly became "since the last restart". Separately, Opus 5 had no price row
  at all, so those turns costed at zero while still counting as requests — a
  conversation that had plainly cost something showed a total far below it.
  Both are fixed going forward; sessions already recorded with a zero total
  stay as they were.
- **Claude 5 Sonnet's introductory pricing now expires on its own.** The rate
  drops to standard on 1 September 2026 and the change was tracked as a note
  telling us to remember; it is now scheduled, so receipts before that date
  keep the rate they were billed at and later ones do not.
- **An agent updated by a new Clodex version now picks up its new instructions.**
  An agent's instructions are frozen while its conversation is warm — rewriting
  them mid-conversation would throw away everything it has cached, so changes
  are handed over as a diff instead. What was missing was the other half: at a
  /clear or a compact, where the conversation is gone or already being rebuilt,
  the frozen copy can safely be replaced. It was not being replaced, so an agent
  running across an upgrade could keep instructions from a week earlier
  indefinitely — one seat here ran six days that way. Refreshing costs nothing
  at a /clear and rides a cost the compact has already paid.
- Vendored wirescope v0.6.47.
- **An agent that gets an irrelevant memory now drops it without telling you.**
  Retrieval matches on words, so it misses — and when it did, agents announced
  the miss: one idle seat was handed a memory about an unrelated project,
  correctly declined to act on it, then summarized it back to you "so it isn't
  lost". The hint said to ignore it if unrelated, but said more loudly that it
  would not be repeated, so agents preserved it rather than dropping it. An
  unrelated memory is now dropped in silence, which is what it cost you nothing
  to receive.
- **A memory attached to a turn now says when you said it.** Hints arrived
  undated, so a claim from two years ago read as current — "your branching
  strategy is main/qa/devel" asserted flatly, with nothing to tell the agent it
  described work from 2024. Measured over the live stores: of 22 memories
  delivered across 30 questions, 15 were over a year old and 7 of those had no
  date recoverable from their own wording. Each memory now carries the month it
  was learned. Which memory rides is unaffected — the date is shown, never
  matched.
- **A Preferences toggle that cannot act now says so.** Three checkboxes — the
  resume-time transcript bake and both hint settings — did nothing unless
  wirescope was on, but you could still tick them, save, and
  relaunch to find them still ticked and still inert. They are now greyed with
  the reason underneath, and semantic ranking greys the same way when hints
  themselves are off. Your choices are remembered, not discarded: turn the proxy
  back on and they return as you left them.
- **The semantic pass no longer throws away the memory your question matched.**
  It was meant to reorder what the word-matching gate found; it was instead
  re-ranking the whole store and replacing that result outright. Asking "any
  other colleagues in my orbit?" matched a memory listing your colleagues on two
  words — and delivered three about an assistant project, LinkedIn posts and
  parenting, because they scored a hundredth of a point higher in a range the
  whole store fits inside. Measured over 12 questions: 41% of delivered memories
  were ones the question had actually matched, and on half of them every match
  was discarded. Now 100%.
- **A personal question now retrieves memories that actually mention it.** In a
  memory store about one person, every unit is similar to every question about
  that person — "who are my colleagues?" spanned 0.600 to 0.584 across its whole
  result, so what rode was three confident units about agent collaboration and
  AWS networking while the ones naming actual colleagues sat far below. A memory
  must now share a word with the question, and the pool it is chosen from is wide
  enough for that to mean something. Measured over 14 personal questions:
  precision rose from 40% to 75%, and four questions the store simply cannot
  answer (pets, music, and two others) now stay silent instead of shipping three
  confident irrelevant memories.
- **A hint no longer outlives the draft it was ranked against.** Arming happens
  at a typing pause, so a draft you keep editing could leave a hint registered
  against text that no longer exists. Continuing to type already replaced it;
  what didn't was editing your way down to *no* match — the previous winner
  stayed armed and rode the request. The hint slot is now cleared whenever the
  current draft earns nothing, including when it becomes unreadable (history
  recall, tab completion) or drops back below the length floor.
- A hint now says it is retrieved rather than verified: where one conflicts with
  what you just said, the agent is told you are right.
- **A hint can carry more than one memory, bounded by characters rather than by
  a count of one.** Short units — which is most of the common store — now ride
  together instead of one at a time, so a question the store answers in three
  places gets all three rather than whichever sorted first. Measured across
  eight matching questions: 19 units delivered where there were 8. The winner
  always rides; runners-up are admitted only while they stay close to it in
  score and inside the budget.

## 4.12.0 — 2026-08-03 — Memory an agent can actually use

The theme is retrieval: an agent now gets the right memory attached to the right
question, without anyone having to know the memory exists.

### Contextual hints

- **Hints arrive on the turn they were meant for.** A hint is attached to a
  single request, and arming it when you pressed Enter registered it ~200-300 ms
  after that request had already gone — so it rode the *next* turn and answered
  a question you had moved on from. Arming now happens on a brief typing pause,
  before Enter exists. If a message is delivered to the seat while a hint is
  waiting, it queues behind your draft instead of consuming the hint.
- **Short personal questions work.** "how old is my son", "where do i live" —
  these are one meaningful word after stopwords, and the lexical matcher scored
  every record in the store identically for them, so the "best" match was
  whichever id sorted first. These are now admitted on question shape and ranked
  by meaning. Questions about the *work* ("why is my test failing", "where is my
  config file") are deliberately excluded: measured 0 false hints across 14 of
  them.
- **Common memory.** A shared store every agent can match against, ranked as its
  own corpus, for facts that belong to you rather than to one agent.
- **A hint now says where it came from**, and no longer causes an agent to
  retract a correct answer. Previously an agent could answer from a hint, fail to
  find the source on the next turn (the hint is deliberately not repeated), and
  disown its own correct answer as something it had invented.
- Hints have a Preferences checkbox, and semantic ranking has its own.

### Semantic ranking (optional — needs Ollama)

Ranking by meaning rather than by shared words. **Ollama is not a dependency**:
without it every path reports "no opinion" and hint behaviour is exactly what it
was before — no errors, no hangs, no degraded mode. With it (`nomic-embed-text`),
hints get markedly better at paraphrase.

Note for anyone who enabled this during development: a caching bug caused each
agent's indexing pass to evict every other agent's vectors, so the feature could
never warm up. Fixed.

### Memory store

- `[agent:memory remember] tags=a,b` is parsed instead of being swallowed into
  the body — tags written this way previously vanished, taking any `pinned=true`
  after them with it.
- The operator owns pinning. An agent's own `pinned=true` is a recency nudge, not
  a guaranteed slot, and short recent units ride in full by default.
- Unknown frontmatter keys survive a rewrite instead of being dropped, and tags
  are searchable.
- The save instruction now asks for one usable claim rather than an essay —
  memories over ~600 bytes are never delivered in full, so a long memory is
  closer to no memory.
- A memory offered in truncated form can now actually be loaded. Recall searched
  only the agent's own store, so any offer naming a common-store id answered "no
  match" — an instruction the agent could not follow, failing silently.

### Teams and intents

- `[agent:context clear]` takes an optional continuation body, so a cleared
  session can brief its own next conversation instead of waking up amnesiac.
- `[agent:spawn]` honours a template's env through the reviewer allowlist.
- Exec definitions take a `${TEAM_ROOT}` placeholder, so one definition serves
  every team.

### Fixes

- Typing in a session no longer stalls for ~200 ms when hints are enabled; the
  ranking pass had been running on the keystroke path.
- The draft a hint ranks against now models a line editor, so Ctrl-W, Ctrl-K,
  cursor edits and history recall no longer rank text you had already deleted.
- Operator messages delivered to several sessions were journalled once per
  destination, inflating the index with duplicates; they are collapsed, keeping
  every origin.
- `REGISTRY_DIR` resolves to the app root rather than `CLODEX_HOME` for teams.
- Vendored wirescope v0.6.46.
