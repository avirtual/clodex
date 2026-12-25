# suite-runner.js

## runJob
The engine runs git in a job tree only before `isolation.prepare`: once the suite user has written there, a planted `.git/config` would execute as the engine user, which has sudo in the image. Deps hits are linked before `prepare` for the same reason (the tree is still engine-owned); a miss is moved and linked back by the helper's `seal`. Pinned by the source-shape test in `test/suite-runner.test.js`.

## createSuiteRunner
`work` is resolved with `realpathSync`: `clodex-suite-exec` compares paths as strings against `pwd -P` of its work root, so a symlinked `<work>` (macOS `/var` → `/private/var`) would be refused.
`start()` resumes a recovered queue; a constructed runner does not pump until `start()`, a submit or a commit.

## maintain
Maintenance checks for a live job before each mirror gc and again before removing anything: a submit can land while `git gc` runs. `commit` waits for a running maintenance before `ingestPack`.
Cleanup: mirrors and deps entries are evicted when idle past `cacheIdleMs` or while their total exceeds `cacheMaxBytes`, oldest first; box images follow age only (`pruneBoxImages`, docs/notes/suite-box.md `listBoxImages`).

## info
`slots.inUse` reports `slotTotal` while a maintenance pass runs: `pump` starts nothing then and `commit` waits for it, so a source's `pickRunner` must not read the runner as free.

## boxPrunePlan
A box image's usedAt lives in `cache.json` under `box:<definition hash>`, stamped at a job start naming that definition and by `recordBuilt`; the colon keeps it apart from the `mirrors/` and `deps/` path keys, and `reconcile` keeps `box:` rows because they name no path. `pruneBoxImages` re-plans each image just before its `image rm`, so a job that lands during the listing protects its image. It lists at most once per `BOX_PRUNE_EVERY_MS` (an hour) per process, a failed listing included, because `tick` calls `maintain` every 15 s on an idle runner; after a successful listing it drops every `box:` row whose image was not listed.

## noneIsolation
Runs the suite as the engine user with the scrubbed env only; it does not meet the no-credentials requirement and is for a loopback throwaway box. The launch guard in `test/helpers/host-launch.js` refuses every host start whose scratch root lies inside the real Clodex home, so a macOS runner with `isolation: none` that runs this repository's own suite needs its work root (`CLODEX_SUITE_WORK`) outside the Clodex home.

## userIsolation
`sudo` resets the environment, so the job env travels to the helper as `KEY=VALUE` arguments for `env -i`, and `CLODEX_SUITE_WORK` / `CLODEX_SUITE_USER` cannot be overridden through sudo; they exist for the helper's shell test. `kill` calls the helper's `reap`: the engine user cannot signal the suite user's processes.
`reap` and `seal` kill every process of the suite user with one `kill -KILL -1` issued as that user (`setpriv`), which the kernel delivers in a single pass a forking process cannot outrun; `pkill` walks a process list and can miss a child forked after the walk. Because the kill reaches every suite process, `finish` reaps only a job that reached `setup`. The helper's `prepare` chowns `tree`, `home` and `tmp` but leaves the job directory engine-owned, so the suite user cannot swap `tree` for a symlink before `seal` moves paths out of it as root; `seal` also kills the suite user's processes before checking `tree`. Chowning only those three directories needs root, so no test covers it; the manual check below covers it.

`prepare <job> <mirror> [<entry>]` closes every mirror (mode 0700) and opens the job's own one to the `clodex-suite` group (0750, read-only): the job tree reads its objects through `.git/objects/info/alternates`, so the mirror cannot be denied outright. `reap` closes every mirror again. Because of that and the `kill -1`, userIsolation carries no `parallel` flag and `startable` keeps native jobs one at a time whatever `slots` is, so one open mirror is enough. Deps entries follow the same rule: at rest every entry is 0700 and every marker 0600 under `deps/` and `deps/<repoKey>` at 0711 (no listing), `prepare` closes every entry and opens only the job's own one to the group (0750), `seal` leaves the entry it built at 0750 to the group, and `reap <job> <entry>` closes that entry. An entry's name is sha256 of `setup.run`, the key files and the `envKey` that `/api/suite/info` serves, so another tenant can compute it: the mode is the barrier, not the name. The cache index `cache.json` stays out of the work root, and `createSuiteRunner` resets every mirror to 0700 and every deps entry and marker to 0700/0600 at start. The group switch needs root: the helper's shell test covers the path refusals and `reap`'s close of exactly the named entry, source-shape pins cover `prepare`'s and `seal`'s mode lines, and only the manual check below proves the suite user's actual view.

## jobPaths
A job's work dir is `jobs/<first 8 hex of sha256(id)>`, so the tree, home and temp dir under `/var/lib/clodex-suite` are 40, 40 and 39 bytes whatever the id (on macOS `<home>/suite-work` adds the length of the home path): Unix socket paths a suite creates under `TMPDIR` must stay under 108 bytes (104 on macOS). The job record and store keep the full id.

## envIdentity
`imageVersion` and `imageRev` come from `/etc/clodex/image.json`, which the Dockerfile writes from the `CLODEX_VERSION` and `CLODEX_GIT_SHA` build args that `scripts/publish-image.sh` passes; both are in the hash behind `envKey`.
`lang` is the locale jobs run with (`jobLang` of the runner's platform), not the node process's `LANG`; switching to it changed the `envKey` of every existing runner once.

## childEnv
`GIT_CEILING_DIRECTORIES` is the job dir: git does not search the ceiling itself or above it, so `tree` (its own `.git`) is found and `tmp`, `home` and anything created under them never reach a repository enclosing the work root. Measured on a Mac whose home is a work tree: without it, job fixtures created a branch, worktree metadata and a fetch in the operator's repository. The engine's own git calls need no ceiling: they run in the mirror (a bare repo, found as the cwd) or in `tree` only after `init` succeeded.

## enclosingRepo
`createSuiteRunner` refuses a work root at or under a directory holding a `.git` entry (directory, linked-worktree file, or a work root inside `.git` itself). It walks parents instead of spawning git so it works without git; it does not detect a bare repository not named `.git`.

## moveState
The runner's state (`statePaths`: the job store, `cache.json` and `ledger.jsonl`) lives under `CLODEX_DATA_DIR` when it is set (`/data/suite-runner` in the image, on the data volume and under `/data` at 0700), else under the Clodex home; `suiteRunnerOptions` in remote-wiring.js passes the Clodex home as `oldRoot`, and `moveState` moves what it finds there on start. The container layer and the volume are different filesystems, so the move falls back from `rename` to a copy on `EXDEV`. A job id already at the new place keeps the new copy, and the old ledger is prepended to the new one.

Manual check, not machine-verifiable: the privilege drop, the mirror and deps isolation and the image build need one run in the published image.

```
docker build -f docker/web/Dockerfile -t clodex-runner-check .
docker run --rm --entrypoint bash clodex-runner-check -c '
  set -e
  W=/var/lib/clodex-suite; X="sudo -n /usr/local/libexec/clodex-suite-exec"
  for j in check1 check2 check3; do mkdir -p $W/jobs/$j/tree $W/jobs/$j/home $W/jobs/$j/tmp; done
  M=$W/mirrors; A=$M/$(printf "a%.0s" {1..40}).git; B=$M/$(printf "b%.0s" {1..40}).git
  DA=$W/deps/$(printf "a%.0s" {1..40})/$(printf "e%.0s" {1..64}); DB=$W/deps/$(printf "b%.0s" {1..40})/$(printf "f%.0s" {1..64})
  mkdir -p -m 0711 $M $W/deps; mkdir -m 0711 $(dirname $DA) $(dirname $DB); mkdir -m 0700 $A $B $DA $DB
  echo own > $A/HEAD; echo other > $B/HEAD; echo A-deps > $DA/stamp; echo B-deps > $DB/stamp
  $X prepare $W/jobs/check1 $A $DA; stat -c "%U %n" $W/jobs/check1 $W/jobs/check1/tree; stat -c "%a %G" $A $B $DA $DB
  $X run $W/jobs/check1 HOME=/tmp -- sh -c "id -un; env | sort; cat /home/clodex/.clodex/x 2>&1 | head -1; cat $A/HEAD; ls $M 2>&1 | head -1; cat $B/HEAD 2>&1 | head -1; ls $W/deps 2>&1 | head -1; cat $DA/stamp; cat $DB/stamp 2>&1 | head -1; cat $W/cache.json /data/suite-runner/cache.json 2>&1 | head -2"
  $X prepare /etc || echo refused
  $X reap $W/jobs/check1 $DA; stat -c "%a" $A $DA
  $X prepare $W/jobs/check2 $B $DB
  $X run $W/jobs/check2 HOME=/tmp -- sh -c "ls $W/deps 2>&1 | head -1; ls $(dirname $DA) 2>&1 | head -1; cat $DA/stamp 2>&1 | head -1; cat $DB/stamp"
  $X reap $W/jobs/check2 $DB
  $X prepare $W/jobs/check3 $A $DA; $X run $W/jobs/check3 HOME=/tmp -- cat $DA/stamp; $X reap $W/jobs/check3 $DA
  ls $W/jobs; stat -c "%a" $A $B $DA $DB'
```

Expected: `clodex <job dir>` then `clodex-suite <job dir>/tree`; `750 clodex-suite`, `700 clodex`, `750 clodex-suite`, `700 clodex`; `clodex-suite`; an env of `HOME=/tmp` plus at most the shell's own `PWD`, `SHLVL`, `OLDPWD` (no `CLODEX_*`, no `CLAUDE_*`, no `PATH` from the engine); `Permission denied` for the `.clodex` read; `own`; `Permission denied` for the `ls` of the mirrors and for the other mirror's `HEAD`; `Permission denied` for the `ls` of `deps`; `A-deps`; `Permission denied` for B's entry; `No such file or directory` for `$W/cache.json` and `Permission denied` for `/data/suite-runner/cache.json` (the index's real path; `/data` is 0700); `clodex-suite-exec: refusing /etc: …` then `refused`; `700` twice. From B's job (check2): `Permission denied` for the `ls` of `deps`, for the `ls` of A's repo dir and for A's entry read by its exact name, then `B-deps`. A's job again (check3): `A-deps`. Last, an empty `jobs` listing and `700` four times.

## reconcile
Runs once per runner, after the restart reaps and before the first job (`recovering` holds `pump` and `maintain` until it ends); `start()` never runs it. An index row whose path is missing is dropped, a deps entry without both an index row and its marker is removed, and so is any other file in a repo's deps dir (an orphan marker would otherwise read as a hit with no entry behind it). An unindexed mirror is left to `maintain`, which reads a missing row as `usedAt` 0 and evicts it as idle.

Runner mode keeps its state on two volumes, both mounted by compose.yaml and neither declared by the image: the data dir `/data` (`clodex-data` in compose.yaml: the job store, `cache.json` and `ledger.jsonl` under `suite-runner/`) and the work root `/var/lib/clodex-suite` (`clodex-suite-work`: `mirrors/`, `deps/` and the transient `jobs/`). The work root stays outside `/data`, which is 0700 to the engine user, because the suite user must traverse it to reach its job tree. An empty named volume mounted there is seeded by Docker from the image directory (`clodex:clodex`, 0711, set in the Dockerfile; a plain `docker run` needs `-v <name>:/var/lib/clodex-suite`), and `createSuiteRunner` chmods the work root to 0711 at every start; a work root the engine user does not own fails that chmod and leaves runner mode off. Keeping only the data volume loses every mirror and deps entry: the next job of each repo uploads its full pack and reruns setup, and `reconcile` drops the stale index rows. Keeping only the work volume loses the job records, outputs and ledger, and with no index `reconcile` removes every deps entry and `maintain` evicts every mirror.

Manual check, cache across a replacement: create two named volumes and start the image with `-v <data>:/data -v <work>:/var/lib/clodex-suite` in runner mode, run one job with a `setup` from a client, then `docker rm -f` the container and start a new one with the same flags and volumes. Submit the same tree and setup under a new job id: the submit answers `queued` with no pack upload (not `awaiting-pack` with an empty `have`), the job's `setupMs` is a deps hit (no setup run, the entry's stamp unchanged), and `/data/suite-runner/cache.json` names only entries present under `/var/lib/clodex-suite`.

## resolveFs
Inside Electron (main process and `ELECTRON_RUN_AS_NODE`) `fs` presents a `.asar` file as a directory: `lstatSync` says directory, `readdirSync` lists its members and `chmodSync` on a member fails `ENOTDIR`, so sealing a deps folder holding `electron/dist/.../default_app.asar` failed the job as `setup-failed`. `original-fs` is Electron's unpatched module; plain node (headless-main.js) has none and falls back to `fs`. `process.noAsar` would fix the walk too but changes how the host app loads its own archive. `scripts/electron-smoke.js` seals a real archive under Electron. suite-client.js only appends and reads its ledger files and suite-snapshot.js only touches the mirror and its temporary object dir, so neither walks job- or setup-produced content.

## recoverBox
An interrupted box job's dir is never removed on configuration alone: with `box` null at start it joins the box hold, and only a sweep that Docker confirms empty (the box's `sweep`, also on a `labelsOnly` box, or `boxSweep` when `box` is null) removes it. A failed `docker ps` is never read as empty. The hold is persisted as `box-hold.json` in the state dir, because a restart finishes the interrupted job and nothing else would remember the dir.

## boxState
With `box` null, or a `labelsOnly` box and no named want, `info.box` is null and a box submit is 409 even while dirs are held: the hold only gates box jobs on a runner that has a box.

## detachTree
`detachTree` runs after the tree-hash proof and before the deps key, for box jobs only; `HEAD` and the index survive the repack, so `git status`, `git log -1` and `git rev-parse HEAD` work in a detached tree with the mirror gone (pinned in `test/suite-runner.test.js`). `runJob` binds `isolation` to the job's adapter so the source-shape pin on `isolation.prepare` keeps applying to both adapters.

## MAX_SLOTS
A runner's `slots` is written by the Preferences Apply (`suiteRunner:set`) and by `setSuiteRunnerSlots` in remote-wiring.js (`POST /api/testjobs/slots`, `clodexctl patch testjobs --slots N`), which validates against this constant. Either write applies through `applySuiteRunner`: at once on an idle runner, else after the running jobs drain.

## NAMED_BOX_WAIT_MS
A source asks `info` with the peer client's 5 s request timeout, and a named probe makes up to three Docker calls of `PROBE_MS` (5 s) in sequence; 2.5 s leaves half the source's timeout for the wire and `ensureIdentity`. Past it `info` answers `probing` and the probe keeps filling `namedBoxes`.

## NAMED_BOX_TTL_MS
Every box change the runner makes itself (a build ending, an image it prunes) drops its entry through `forgetBox`, and disabling or re-enabling the runner builds a new `createSuiteRunner` with an empty map, so the TTL only bounds changes made outside the runner (a manual `docker rmi`); 30 s matches the unnamed probe's `PROBE_TTL_MS`. A stale `ready` costs nothing worse than a refused submit, because `submit` and `buildBox` probe through `boxState`, uncached.

## NAMED_BOX_MAX
`namedBoxes` is keyed by definition hash and rev and evicts in insertion order; the bound caps it against a source that asks for many hashes.

## NAMED_BOX_RETRY_MS
An `unavailable` box state (a Docker timeout, an unreachable daemon) or an unread free-space reading in `rooms` is refreshed after 5 s instead of 30 s, so one Docker hiccup does not keep a member out of picks for the full TTL.

## cachedRead
An expired entry still answers its last value while one refresh runs in the background; the refresh writes only while the key still maps to the same entry, so a `forgetBox` during it is never undone. The first-ever read of a key is the only one that waits on Docker. `rooms` caches `box.freeBytes` for `buildAnswer` on the info path only; `submit` and `buildBox` read it live through `readRoom`.

## queue
Order: every non-shadow job (`shadow !== true`) before every shadow job, then aged jobs (`QUEUE_AGED_MS`) by `seq`, then the rest: ordinary before `extended`, then `KIND_ORDER`, then `seq`. Age counts from `committedAt`, stamped with `seq` in `enqueue`, so an aged job never passes one that entered the queue before it. The 30 minutes is a third of the wait measured on 2026-12-23, when a long-lane hand job expired twice at its 90-minute queue budget without starting because ticket checks kept arriving; a lane job above `extendedMs` is `extended`, so the bound lifts that term as well as `KIND_ORDER`. `extendedMs` stays at 36 min while `maxTimeoutMs` is 90: `extended` is the lane rule (one long lane job per home, sorted after ordinary jobs, never `alone`) and must not follow the no-lane ceiling, or a 50-minute lane job would lose it and a 90-minute lane ceiling would mark nothing extended; a gate job has no lane, so it is never `extended` and keeps `alone`. A shadow run decides nothing, so it never starts ahead of a deciding run or another team's hand job; only the sort key carries this, so `startable`, `pump` and the exclusive head rule see the reordered queue unchanged. `exclusiveOf`: a long-lane refusal keeps `exclusive: 'ignored'` and names the cause in `exclusiveReason`: a client maps an unknown `exclusive` value to `unsupported` and would report the runner as too old. Runners from 5.270.0 to 5.286.0 send `ignored` with no reason.

## discardStore
A pruned store is renamed to `.gone~<hex>` (a name no job id can take) before its background removal, so a resubmit of the same id never shares the directory, and a quit mid-removal leaves a dir that `recover` drops through its id-mismatch branch at the next boot.

## forceRemoveAsync
Job-end tree removal (`reap` in `noneIsolation`, `retain`) runs here off the main thread; measured: a synchronous removal of a ~746 MB box job dir blocked the runner for up to 63 s. `finish` still awaits `reap` before the slot frees, and a done job's work dir left by a quit mid-removal is swept by nothing at boot (it is never reused: `jobPaths` hashes the id). `maintain`'s cache eviction stays synchronous: `reconcile` would keep a half-removed deps entry whose marker survived.

## boxNeverStarted
Measured on Docker 29.9.2: a daemon start error naming a missing path (`--device=/dev/<absent>`) exits 127, "permission denied" 126, other start errors 125, the same codes a started suite can return. `--rm` removes a container that never started, so nothing is left to inspect afterwards, and the box's stdout and stderr belong to the suite. Any 125 under a list counts as a start failure, since the client's own option errors (`unknown flag: …`, `invalid argument …`) exit 125 with no daemon line; for 126 and 127 the client's `docker: Error response from daemon:` line in the stderr is the only start signal the adapter has.

## shotsAfter
A native shots job under `userIsolation` is refused at `submit` (`shots-unsupported`): the helper's `prepare` chowns only `tree`, `home` and `tmp`, so the suite user cannot write `shots`, and its `kill` is the helper's `reap`, which deletes the job dir before anything could be collected.
