# cli/src/deploy.js

## runDeploy

The checked list that `pinnedSshArgv` returns is valid only for the spawn that follows at once: the pin file and the ssh settings it was checked against can change.
Build it right before the call and never keep it.
The promise waits for `close`, because Node can emit `exit` before the child's output is read to its end and a marker line would be missed. The grace after `exit` exists because a process the child leaves behind can hold the pipes open so that `close` does not come, and its length is a chosen value, not a measured one.

## deployVerb

The enrolling path keeps this order: usage refusals, the pin (held or captured), the login run without the `--ssh-opt` values, the install, the read-back, the two probes, the save. A key captured after the install would only say which host answered later, not which host was changed.
`enrollPin` makes one real login without the `--ssh-opt` values: the saved context and the read-back hold none of them, and comparing settings shows host, user and port only, not whether a login works. An option needed only to log in, such as an identity file, would otherwise let the node make its token and then fail the read-back.
The login run is made for a held pin too.
When the install reports `created`, the order is: created, then `dropSavedToken`, then every exit after the ssh run ended and every later call. The tokens that the contexts for the destination and port held belong to an installation that is gone: each is not only a login that fails, it is a secret that every later call would send to the replacement installation. So they leave the file before the exits of an installer that did not finish (a failure, a lost ssh connection, a timeout, a sudo stop), and before the gate check, the read-back and the probes. The next run on that host reports `kept`, so no later run would drop them. The drop covers every entry of the destination and port, in one save, because a token of a replaced installation must not be sent, whatever the context is called.

A first deploy without `--wire-gate` runs as `enroll`, through the same path. A first deploy is one that came through `dispatchDeploy` (`enrollFirst`) without `--no-ctx`, with a contexts file that could be read, whose name has no entry there, or has one that `--force` replaces and that `savedEntry` does not match (another ssh destination or another port).
`upgrade` never reaches it because it calls `deployVerb` without `enrollFirst`: it works on a context that exists, and must not take a key on first use or read a token nobody asked for. The admin exec script goes through `dispatchDeploy`, but it builds the line with the name, destination and port of a saved record; when that record's `ssh` is that destination, as every deploy saves it, `savedEntry` matches.
A non-empty `CLODEX_DEPLOY_NO_ENROLL` in the CLI's environment makes `dispatchDeploy` pass `enrollFirst` false and refuse an explicit `--wire-gate enroll`; the admin exec script sets it. Resting that on the saved record alone is the wrong change: the CLI reads the contexts file again after the script checked it, and a record deleted or edited in between would make the run a first deploy.
`enrollPin` makes the contexts folder before the login run: the folder of the pin files needs a parent, and a client that never saved a context has none.

A run without `--wire-gate` (`upgrade` too) passes the fresh input on every run, because a host with no installation must not start with an open wire. The installer decides whether it acts, not the client's memory: a saved context does not prove that the host still has the installation. When such a run is no first deploy and reports `created` it follows the `node-only` path from there on. With any other word it takes the same check without a token when the node reports `gated` and this client holds no token for it, because a first run that stopped after `created` leaves exactly that state, and it ends with exit 4 only when a context of this node was there at the start and is left without a token; otherwise it sends the saved token and prints what a run that asked for nothing prints.

## deployDockerVerb

The saved pin is read before docker starts: `docker run` can take minutes, and a contexts file rewritten or broken in that time must not leave the check without the pin.

The image is a positional in the argv of both `dockerRunArgs` and `dockerTokenSeedArgs`, and it is checked for a leading hyphen once, here, before either is built.

The held wire token is kept only for the same container over the same and only transport, because the new entry's transport is where that token is sent: matching on destination and port alone would pass an ssh-installed node's token to the container's context, and a second transport in the held entry is where a later command could send it. The token is read at save time, as the pin is. Keeping a held token beside a different supplied one would leave the context with a token this run did not give the container.

## noEnroll

With `CLODEX_DEPLOY_NO_ENROLL` set, `deployHelmVerb` and `deployFargateVerb` save and send only the token the context held for the same deployment when the run started. The chart still gets the release's own value: passing the held one would rotate the token of a live release.

## carryStackParams

Over an existing stack, `ClusterName`, `Persistent`, `SubnetIds`, `SecurityGroupId` and `AssignPublicIp` come from the stack unless their flag is typed. Only the not-found sentence that names the stack, or a stack in `REVIEW_IN_PROGRESS` in the function's own read, opens the defaults and the detection; any other failure stops before a change. A name given as a `--param` key is not listed as kept, because the later override wins. The values are sent again rather than left out for CloudFormation to reuse, because the verb needs the cluster for the context record and the persistence for the verify step.

## stackMissing

The sentence has to name the stack: a login failure's text also holds "does not exist", and unrelated failures carry `ValidationError`. `waitForStackDeletion` ends as deleted on exactly two things, a status of `DELETE_COMPLETE` and the failure that names the stack as missing; a read with no stack in it stops the run, because the context is removed right after the wait.

## fargatePollHello

`stopOnRefusal` is passed only under that switch. A task that is not up yet fails without an HTTP status, so a 401 there comes from a node that answers, and waiting does not change it.

## pollHello

A pin refusal (`pinReason`) is rethrown at once: it does not fix itself, and each retry can make two more `ssh -G` runs.

## ssmSendCommand

The parameters file text is ASCII only: the `aws` CLI decodes a `file://` value by the process locale (measured, CLI 2.33.16).
Its path comes from `os.tmpdir()` and fixed names only: the CLI expands `$NAME` in a `file://` path (measured).
One file serves every retry; the `finally` removes it, and so does the reaper.

## WIRESCOPE_OFF_WORDS

The words speak of the off switch, not of the proxy, and differ from the installer's mode words on purpose: a word that starts with "on" would read as "the proxy is on", which the installer does not know.

## WIRESCOPE_OFF_ENV_WORDS

The installer's reader, `wirescope_env_word`, reads the environment the node's main process was started with, not the unit's `Environment` property: that property can print secret values, and it does not show `UnsetEnvironment=` or `EnvironmentFile=` (measured).
A value other than `off` has its own word because the node treats every non-truthy value of `CLODEX_WIRESCOPE` as off (`wirescopeEnvGate` in `wirescope-supervisor.js`), so `other` does not say which way the node went.
