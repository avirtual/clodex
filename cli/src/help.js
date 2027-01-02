// help.js — contextual help: ONE verb registry, TWO renderings (T43).
//
// The old monolithic HELP string is gone. `VERB_REGISTRY` is the single source
// of truth: the grouped top-level index (`clodexctl` / `--help`) and every
// per-verb view (`help <verb>` / `<verb> --help`) render FROM it — no duplicated
// prose. Adding a verb to main.js's dispatch without an entry here fails the
// registry-completeness test (help.test.js pins the registry against main.js's
// TOP_VERBS), so a future verb can't ship helpless.
//
// The exit-code contract still lives in three places kept in sync: errors.js
// (EXIT), the index footer below, and README.md.
'use strict';

const pkg = require('../package.json');
const { EXIT } = require('./errors');

const VERSION = `clodexctl ${pkg.version}`;

// ── the registry ─────────────────────────────────────────────────────────────
// One entry per top-level verb users TYPE (multi-word families — ctx, deploy, the
// resource-word verbs — are one entry at the granularity `help <verb>` is invoked). Fields:
//   name, group, summary (one line, for the index)
//   usage       one or more invocation lines
//   args        [placeholder, desc] positional arguments
//   subcommands [usage, desc] for multi-word families
//   flags       [flag, desc] — PER-VERB only; global flags (--ctx/--url/--token/
//               -o json/-h/-V) are documented once, in the index footer
//   examples    real, copy-pasteable
//   notes       gotchas the accuracy pass surfaced
const VERB_REGISTRY = [
  // ── daily ──────────────────────────────────────────────────────────────
  {
    name: 'get', group: 'daily',
    summary: 'list or fetch a resource',
    usage: [
      'get sessions [-n WORKSPACE] [-A] [-o json|yaml|wide|name]',
      'get session <name> [-o json|yaml|wide|name]',
      'get workspaces [-o json|yaml|name]',
      'get peers [-o json|yaml|wide|name]',
      'get teams [-o json|yaml|wide|name]',
      'get tickets [--team T] [--state open|done|cancelled|all] [-o json|yaml|wide|name]',
      'get sandboxes [-o json|yaml|wide|name]',
      'get agents [-o json|yaml|wide|name]',
      'get docs [-q <terms>] [--limit N] [-o json|yaml|name]',
      'get doc <name> [--section <slug>] [-o json|yaml]',
      'get worktrees --repo DIR [-o json|yaml|wide|name]',
      'get catalogs [-o json|yaml]',
      'get offers [-o json|yaml]',
      'get testjobs [-o json|yaml]',
      'get nodes [--current] [-o json|yaml|wide|name]',
      'get nodes --versions [-o json|yaml|wide]',
      'get session <name> --subresource skills|args|transcript|profile',
    ],
    args: [['resource', 'sessions|workspaces|peers|teams|tickets|sandboxes|agents|docs|worktrees|catalogs|offers|testjobs|nodes (singular accepted too)'], ['name', 'one object (also accepted as session/<name>)']],
    flags: [
      ['-n, --workspace W', 'filter sessions to one workspace (client-side; default is every workspace)'],
      ['-A, --all-workspaces', 'accepted for muscle memory — already the default'],
      ['--team T', 'tickets only — one team\'s board'],
      ['--state S', 'tickets only — open|done|cancelled|all (human default: open)'],
      ['--repo DIR', 'worktrees only — the repo to list (required; resolved to an absolute path here)'],
      ['-q, --query TERMS', 'docs only — search the help corpus instead of listing it (NAME HEADING SNIPPET)'],
      ['--limit N', 'docs only — with -q, how many hits (1-50, default 20)'],
      ['--section SLUG', 'docs only — with get doc <name>, print ONE section instead of the whole page'],
      ['--current', 'nodes only — print the current node NAME alone (exit 5 when none is set)'],
      ['--versions', 'nodes only — dial every node (4 at a time, 10 s each) and add a VERSION column; (unreachable) when one cannot be reached'],
      ['-o FORMAT', 'json (raw wire payload) | yaml (the same payload as YAML) | wide (extra columns) | name (<singular>/<id> per line)'],
      ['--subresource S', 'sessions only — read one subresource of a named session: skills|args|transcript|profile'],
    ],
    examples: [
      'clodexctl get sessions',
      'clodexctl get sessions -n main -o wide',
      'clodexctl get session bob -o json',
      'clodexctl get tickets --team clodex --state open',
      'clodexctl get sessions -o name | cut -d/ -f2 | xargs -n1 clodexctl logs',
      'clodexctl get session bob --subresource skills',
      'clodexctl get session bob --subresource args',
      'clodexctl get session asst --subresource profile',
      'clodexctl get nodes',
      'clodexctl get nodes --current',
      'clodexctl get nodes --versions',
      'clodexctl get offers',
      'clodexctl get testjobs',
      'clodexctl get docs',
      'clodexctl get docs -q "park resend" --limit 5',
      'clodexctl get doc messaging --section anchors',
    ],
    notes: [
      'get nodes reads the LOCAL contexts file and opens no transport — it works with every node unreachable. Only --versions dials. The token is never printed, in any -o format.',
      'get sessions and get catalogs run against a node of ANY version. Every other resource needs the resources API — an older node, or one that does not serve that resource (a headless node has no sandboxes), answers with the upgrade line and exit 1.',
      '-n filters on each row\'s own workspace field, so it needs nothing from the node. It is ignored on the node-scoped resources (peers, teams, tickets, sandboxes, agents, docs, worktrees).',
      'Default columns: sessions NAME TYPE ACTIVITY CWD; workspaces ID NAME; peers ID LABEL ONLINE HOST VERSION; teams NAME; tickets ID TEAM STATE TITLE; sandboxes ID LABEL; agents NAME MODEL DESCRIPTION; docs NAME SECTION TITLE; worktrees PATH BRANCH HEAD; offers SOURCE PEER SLOTS CUSTOM OPEN OS/ARCH CPUS MEMORY RUNTIME; testjobs STATE TEAM TICKET KIND ISOLATION IMAGE AGE QUIET PASS/FAIL.',
      'get offers lists this node\'s own box offer (SOURCE self) and the offers it has heard from peers: SOURCE hello (a peer this node dials) or announce (a peer that dials this node). Discovery only: an offer is a listing, nothing runs because of it.',
      '-o wide adds: sessions WORKSPACE; peers URL PLATFORM; tickets ASSIGNEE BRANCH; agents TOOLS; worktrees MAIN DETACHED LOCKED PRUNABLE. workspaces, teams and sandboxes have no wide columns.',
      'get docs lists the help corpus (the same pages the desktop Help window shows); -q searches it and prints NAME HEADING SNIPPET instead. describe doc <name> prints one page, and --section <slug> prints one section of it — a page is 10-25k tokens, a section usually under 2k.',
      'get tickets without --state shows the OPEN board; -o json sends no state and returns every state, the server\'s own default. A ticket id (t42) and a --state value are both checked here, before any request.',
      '--subresource skills|args print the raw JSON payload; --subresource transcript is a one-shot read of the same transcript `logs` reads (use `logs -f` to follow; -f here is forced off, not honoured). -o wide|name are accepted by the parser and ignored on all four: skills and args are always JSON, transcript renders exactly as `logs` does, profile prints its YAML.',
      '--subresource profile prints an assistant seat\'s profile YAML as-is ((no profile) when none); -o json|yaml prints the wire body.',
    ],
  },
  {
    name: 'exec', group: 'daily',
    summary: 'make a session do something and show the result',
    usage: 'exec <name> <text…> [--timeout N] [--quiet-ms N] [--raw] [--pty] [-o json|yaml]',
    args: [['name', 'target session'], ['text…', 'a prompt (agent) or a command (bash)']],
    flags: [
      ['--timeout N', 'seconds — hard ceiling on the whole verb (agent: 300, bash/pty: 30)'],
      ['--quiet-ms N', 'pty mode: idle window that ends collection (default 750)'],
      ['--raw', 'pty mode: keep ANSI (default strips it)'],
      ['--pty', 'force the PTY mode — type into the live TUI screen of an AGENT (deliberate)'],
    ],
    examples: [
      'clodexctl exec builder "npm test"',
      'clodexctl exec bob "summarize docs/architecture.md" --timeout 600',
      'clodexctl exec bob y --pty',
      'clodexctl exec builder -- grep -n foo file',
    ],
    notes: [
      'ROUTES by the session\'s authoritative type (one GET /api/sessions): an agent (claude/codex/anything not bash) gets a prompt + waits for the turn to end, then prints the reply; a bash session runs the command in its PTY and prints the terminal output.',
      '--pty takes the PTY path whatever the type — the way to answer a dialog on an agent. It skips the type lookup entirely.',
      '-o json carries mode:"agent"|"pty" so a script can tell which path ran.',
      'exec ALWAYS executes — there is no --no-enter (use `input` for raw partial keystrokes). Use -- before a command with dashes.',
      'In pty mode exit reflects DELIVERY (typed + went quiet), NOT the remote command\'s status — screen bytes carry no exit code. The echoed command + prompt are part of the printed output (honest terminal truth).',
    ],
  },
  {
    name: 'logs', group: 'daily',
    summary: 'print a transcript slice, or follow it live',
    usage: [
      'logs <name> [--tail N] [--since D] [--timestamps] [-f|--follow] [-o json|yaml]',
      'logs node [--tail N] [--since D] [-o json]',
      'logs testjob <id> [--stderr] [--tail N] [-o json]',
    ],
    args: [['name', 'session whose transcript to read (or the literal `node` for the engine\'s own log, or `testjob <id>` for a test box job\'s output)']],
    flags: [
      ['--tail N', 'last N entries (default: the server\'s slice)'],
      ['--since D', 'only entries newer than a duration (30s|10m|2h|7d) or an ISO-8601 instant'],
      ['--timestamps', 'prefix each entry with its wall-clock time (a `-` where the entry carries none)'],
      ['--stderr', 'logs testjob: read the job\'s stderr instead of its stdout'],
      ['-f, --follow', 'kubectl -f: print the tail, then stream new entries as each turn lands'],
    ],
    examples: [
      'clodexctl logs bob --tail 20',
      'clodexctl logs bob -f -o json | jq',
      'clodexctl logs bob --since 30m --timestamps',
      'clodexctl logs node --tail 200',
      'clodexctl logs testjob j-4f2a --stderr --tail 50',
    ],
    notes: [
      '`logs node` prints the NODE\'s own engine log (not a session transcript), so a headless box can be checked without a shell on it. It takes no name, does not follow, and secret-shaped values are masked by the node before they reach the wire.',
      '`logs testjob <id>` prints the tail of one test box job\'s stdout (or --stderr) once, as plain text: escape sequences and control characters are stripped. It does not follow; "output expired" means the job is known but its files are gone. Operator token only.',
      '--since bounds the INITIAL page only under -f; the stream that follows is unfiltered. It is also re-applied client-side, so an older node that ignores it still yields nothing older than the instant.',
      'follow subscribes to /api/events and refetches the delta on an activity for NAME. Ctrl-C exits 0 (it\'s a pager); non-TTY stdout is fine (pipe into grep).',
      '-o json = messages array one-shot; -o json with --follow = NDJSON (one object per entry).',
      'Survives a dropped stream (60s staleness watchdog + bounded reconnect); a reconnect re-snapshots silently (no duplicate lines).',
    ],
  },
  {
    name: 'attach', group: 'daily',
    summary: 'open a LIVE terminal on a session (ssh-for-agents)',
    usage: 'attach <name> [--read-only]',
    args: [['name', 'session to attach to (any type, any transport)']],
    flags: [['--read-only', 'mirror the screen without taking control (shoulder-surfing)']],
    examples: ['clodexctl attach worker', 'clodexctl attach worker --read-only'],
    notes: [
      'Streams the screen (best-effort scrollback replay, then raw output) and forwards your keystrokes. Ctrl-\\ detaches and is never sent to the remote.',
      'Needs a REAL TTY on stdin and stdout (exit 2 otherwise — use exec/logs for scripting).',
      'exec = ask and wait; attach = be there. Survives a dropped stream (auto reconnect + full re-replay). Replay is recent scrollback, NOT exact terminal state.',
    ],
  },
  {
    name: 'describe', group: 'daily',
    summary: 'every field of one object, as labeled lines',
    usage: [
      'describe session <name>', 'describe workspace <name>', 'describe peer <id>',
      'describe team <name>', 'describe ticket <id> [--team T]', 'describe sandbox <id>',
      'describe agent <name>', 'describe catalogs',
      'describe node [name]', 'describe node [name] --test [--verbose]',
    ],
    args: [['resource', 'session|workspace|peer|team|ticket|sandbox|agent|catalogs|node'], ['name', 'the object (also accepted as session/<name>)']],
    flags: [['--test', 'node only — open the transport + GET hello, then report identity or the failure'], ['--verbose', 'with --test: also print the transport line and the resolved base URL']],
    examples: ['clodexctl describe session bob', 'clodexctl describe workspace main', 'clodexctl describe ticket t42 --team clodex', 'clodexctl describe node cust', 'clodexctl describe node cust --test --verbose'],
    notes: [
      'describe session X — the seat\'s row plus capabilities (model, tools, intents, prompts, exec grant names) and activity (turns, last turn, pending mail).',
      'A composed human view — only describe session takes -o json (the raw describe body). For machine output elsewhere use `get <resource> <name> -o json`.',
      'describe node reads the LOCAL contexts file (token redacted, never printed) and a bare `describe node` shows the current one. It then dials once (10 s) for the `version` and `host` lines; an unreachable node prints `version     (unreachable: <reason>)` and still exits 0. --test fails the command instead, relaying the tunnel child\'s stderr verbatim, which is the diagnosis surface.',
      'Needs the resources API; an older node answers with the upgrade line and exit 1.',
      'A ticket id is unique per TEAM, not per node: an id on more than one board asks you to add --team and exits 2.',
      'describe peer lists the peer\'s sessions, describe team its roles and activity, describe sandbox its ports, and describe agent prints the definition file verbatim after the key block.',
    ],
  },
  {
    name: 'api-resources', group: 'daily',
    summary: 'what this node can serve — NAME SINGULAR SCOPE VERBS',
    usage: 'api-resources [-o json|yaml]',
    examples: ['clodexctl api-resources'],
    notes: ['The discovery document (GET /api/resources). A node too old to serve it answers with the upgrade line and exit 1.'],
  },
  {
    name: 'version', group: 'daily',
    summary: 'this client\'s version and the node\'s',
    usage: 'version [-o json|yaml]',
    examples: ['clodexctl version', 'clodexctl version -o json'],
    notes: ['-V/--version prints the client line alone and opens no wire; `version` asks the node too.'],
  },
  {
    name: 'web', group: 'daily',
    summary: 'open the node\'s web GUI in your browser',
    usage: 'web [ctx] [--port N] [--no-open]',
    args: [['ctx', 'optional context name (else the current/--ctx context)']],
    flags: [
      ['--port N', 'pin the local port (default: first free of 8080..8090)'],
      ['--no-open', 'print the URL but do not pop the browser'],
    ],
    examples: ['clodexctl web', 'clodexctl web mybox', 'clodexctl web work --port 9000 --no-open'],
    notes: [
      'Opens a FOREGROUND tunnel to the node\'s web-GUI port (saved ctx webPort, else wire-port+1), prints http://127.0.0.1:PORT/?via=tunnel, and pops your browser (best-effort; skipped under --no-open or a non-TTY stdout — the URL is always printed). Holds until Ctrl-C (exit 0).',
      'A keep-alive probe rides the tunnel: a node that stops answering ends the hold with exit 3 instead of serving a zombie tab.',
      'Same tunnel machinery as port-forward — a url (direct) context has no tunnel to ride → usage error.',
    ],
  },
  {
    name: 'info', group: 'daily',
    summary: 'identity + caps + version (also a connectivity test)',
    usage: 'info [-o json|yaml]',
    examples: ['clodexctl info', 'clodexctl --url http://127.0.0.1:7900 --token T info'],
    notes: ['GET /api/peer/hello — the cheapest reachability check for a context.'],
  },

  // ── sessions ───────────────────────────────────────────────────────────
  {
    name: 'create', group: 'sessions',
    summary: 'create a resource on the node, or a local node record',
    usage: [
      'create session <name> --cwd DIR --type claude|codex|bash [--model M] [--arg X …] [--env KEY=VALUE …] [--fork] [-o json|yaml]',
      'create node <name> (one transport flag — see SUBCOMMANDS)',
      'create node --import [--data-dir DIR] [--dry-run] [--force]',
    ],
    args: [['resource', 'session | node (singular or plural spelling)'], ['name', 'new session/node name ([a-zA-Z0-9._-], 1-64)']],
    subcommands: [
      ['create node <name> --url URL [--token T]', 'a direct node (speak http straight at it)'],
      ['create node <name> --ssh HOST [--remote-port N] [--token T]', 'ssh -L tunnel (remotePort default 7900)'],
      ['create node <name> --ssm TARGET [--region R] [--profile P]', 'AWS SSM port-forward tunnel'],
      ['create node <name> --ssm-ecs CLUSTER/FAMILY [--region R] [--profile P]', 'Fargate — task id resolved at connect'],
      ['create node <name> --kubectl POD_OR_SVC [--namespace NS] [--kube-context C]', 'kubectl port-forward tunnel'],
      ['create node <name> --gcloud-iap INSTANCE [--zone Z] [--project P]', 'GCP IAP tunnel'],
      ['create node <name> --az-bastion NAME --az-resource-group G --az-target ID', 'Azure Bastion tunnel'],
      ['create node <name> --token T --tunnel CMD… {port}…', 'generalized tunnel argv ({port} substituted; must be LAST)'],
      ['create node <name> … --token-file FILE | --token -', 'wire token from a file or stdin (trimmed) instead of argv'],
    ],
    flags: [
      ['--cwd DIR', 'working directory for the session'],
      ['--type T', 'claude | codex | bash'],
      ['--model M', 'agent model (rides extraArgs, same as any raw CLI flag)'],
      ['--arg X', 'raw passthrough CLI arg — repeatable (rides extraArgs)'],
      ['--env KEY=VALUE', 'session env var — repeatable. Merged over the node\'s global/workspace scopes. The node re-validates + deny-lists; the ack echoes the keys actually applied and create warns loudly if any were dropped.'],
      ['--fork', 'fork mode (agents)'],
      ['--import', 'node only, no name — seed nodes from the LOCAL GUI\'s stores (read-only)'],
      ['--data-dir DIR --dry-run --force', 'with --import: where to read, write nothing, overwrite collisions'],
    ],
    examples: [
      'clodexctl create session worker --cwd /home/clodex/work --type claude',
      'clodexctl create session b --cwd /w --type claude --model opus --arg --foo',
      'clodexctl create session w --cwd /w --type claude --env AWS_PROFILE=acct --env AWS_ROLE_SESSION_NAME=w',
      'clodexctl create node home --url http://127.0.0.1:7900 --token T',
      'clodexctl create node cust --ssm-ecs my-cluster/clodex --token T',
      'clodexctl create node --import',
    ],
    notes: [
      'Post-create liveness check: a child that dies on exec (e.g. the agent CLI isn\'t on the node\'s PATH) STILL returns a pid, so create waits a beat and re-checks the live list — gone → it says WHY instead of reporting a dead pid.',
      '--env is applied ONLY at create; `exec`/`dm` target an existing session and cannot change its env. A node predating env support drops the keys silently on its side — create detects the missing ack echo and warns.',
      'create node writes the LOCAL contexts file and opens nothing. Exactly one transport flag; --ssm and --ssm-ecs are mutually exclusive; --tunnel is greedy (must be LAST, and needs a {port} placeholder). The first node created becomes the current one.',
      'The typed cloud kinds (ssm/ssm-ecs/kubectl/gcloud-iap/az-bastion) are DATA — safe to --import or to commit to a shared team file; a raw --tunnel argv is code and is never shared by import. --import skips collisions unless --force — a node whose address (ssh host or url) changed under the same token is refreshed in place, keeping its other settings — writes nothing under --dry-run, and never touches which node is current; tokens flow file→file and are never printed.',
      'session and node are the creatable resources; any other resource word is a usage error naming what is supported.',
    ],
  },
  {
    name: 'delete', group: 'sessions',
    summary: 'HARD DELETE a resource on the engine, or forget a node',
    usage: [
      'delete session <name> [--force] [-o json|yaml]',
      'delete node <name> [--force] [-o json|yaml]',
      'delete session <name> --subresource profile [-o json|yaml]',
    ],
    args: [['resource', 'session | node (singular or plural spelling)'], ['name', 'the object to delete']],
    flags: [['--force', 'skip the type-the-name confirm (REQUIRED with -o json|yaml)'], ['--subresource profile', 'delete only the assistant seat\'s profile document — no confirm, the seat stays']],
    examples: ['clodexctl delete session doomed', 'clodexctl delete session doomed --force -o json', 'clodexctl delete node oldbox'],
    notes: [
      'This is a hard delete on the engine — no resume. Confirms by typing the name back unless --force. In -o json|yaml/non-interactive mode --force is required (there is no prompt to answer).',
      'delete node only forgets the LOCAL record (and clears `current` if it named that node) — the engine it pointed at is untouched and keeps running. Same confirm rules.',
    ],
  },
  {
    name: 'restart', group: 'sessions',
    summary: 'restart a session, or the whole node',
    usage: [
      'restart session <name> [--fresh] [-o json|yaml]',
      'restart node [--force] [--wait | --cut-jobs] [-o json|yaml]',
    ],
    args: [['resource', 'session | node — REQUIRED (a bare `restart <name>` is a usage error)'], ['name', 'session to restart (session form only)']],
    flags: [
      ['--fresh', 'session form: start a NEW conversation (default resumes the existing one)'],
      ['--force', 'node form: skip the confirm (REQUIRED with -o json|yaml)'],
      ['--wait', 'node form: restart once the suite jobs it is running finish and sessions are idle'],
      ['--cut-jobs', 'node form: restart now even if that cuts suite jobs it is running'],
    ],
    examples: ['clodexctl restart session bob', 'clodexctl restart session bob --fresh', 'clodexctl restart node --force'],
    notes: [
      'The resource word is mandatory — the two forms do very different things and a bare name would silently pick one.',
      'restart node relaunches the whole engine — every session respawns and the wire drops out from under every client. Confirms unless --force.',
      'A node running suite jobs refuses a plain restart node with their count and exits non-zero: --wait restarts after they finish, --cut-jobs restarts now and cuts them. The two cannot be combined.',
    ],
  },
  {
    name: 'patch', group: 'sessions',
    summary: 'patch a resource — only the keys you pass change',
    usage: [
      'patch session <name> [--arg X…] [--proxy URL] [--restart] [--idle-clear MS|off] [-o json|yaml]',
      'patch session <name> --subresource profile -f <file.yaml|file.json> [--replace] [-o json|yaml]',
      'patch testjobs --slots N [-o json|yaml]',
      'patch testjobs --exclusive honour|ignore [-o json|yaml]',
      'patch testjobs [--box-arg OPT…|--no-box-args] [--box-args-label NAME] [-o json|yaml]',
      'patch node <name> --read-wire-token [-o json|yaml]',
    ],
    args: [['resource', 'session (singular or plural spelling), testjobs or node'], ['name', 'session or node to patch (not in the testjobs form)']],
    flags: [
      ['--arg X', 'set extraArgs — repeatable (replaces the whole list)'],
      ['--proxy URL', 'set the session proxy'],
      ['--restart', 'respawn the session so the new args take effect'],
      ['--idle-clear MS|off', 'clear the seat\'s context after MS idle milliseconds (at least 60000); off removes the setting'],
      ['--subresource profile', 'patch the assistant seat\'s profile instead of its args'],
      ['-f, --filename F', 'with --subresource profile: the YAML or JSON (.json) file to send'],
      ['--replace', 'with --subresource profile: replace the whole profile (merge=0) instead of merging by key'],
      ['--slots N', 'testjobs form: how many suite jobs the node\'s test runner runs at once (1 to 4)'],
      ['--exclusive honour|ignore', 'testjobs form: whether the node\'s test runner runs a job that asks to run alone by itself (honour, the default) or as an ordinary job (ignore)'],
      ['--box-arg OPT', 'testjobs form: an extra docker run option for every test box on the node, value attached (--box-arg=--device=/dev/dri) — repeatable, replaces the whole list; box jobs only, never native ones'],
      ['--no-box-args', 'testjobs form: remove every extra box option'],
      ['--box-args-label NAME', 'testjobs form: the name other machines see for the box options (at most 32 of A-Z a-z 0-9 . _ -); empty clears it'],
      ['--read-wire-token', 'node form: read the wire token of an ssh, helm or fargate node back into its saved context'],
    ],
    examples: ['clodexctl patch session bob --arg --model --arg opus --restart', 'clodexctl patch session asst --subresource profile -f profile.yaml', 'clodexctl patch testjobs --slots 1', 'clodexctl patch node work --read-wire-token'],
    notes: [
      'Needs at least one of --arg / --proxy / --restart / --idle-clear. Undefined keys are left untouched owner-side.',
      'patch testjobs changes only the runner\'s slot count, its exclusive setting or its box options (with their label), one per call; the box options stay on the node and other machines see only the label and a fingerprint; it is refused when the node has no runner or the runner is off. With jobs running it prints how many it waits for; the change applies when they finish. In the ctl tab and [agent:ctl] it runs only against the node\'s own engine.',
      'To READ the same args: clodexctl get session <name> --subresource args.',
      'patch node works for ssh, helm and fargate contexts. For ssh it reads the wire token a node keeps in its own file back into the context saved here. It pins the ssh host key first, reads over that pinned call, checks that the node refuses a call without the token and answers one with it, and then saves both. A pin the context already holds is used as it is and never replaced. For helm it reads the token with kubectl from the release\'s secret, for fargate with aws from the stack\'s secret; it makes the same check and saves the token alone.',
    ],
  },
  {
    name: 'query', group: 'sessions',
    summary: 'read structured session telemetry (JSON)',
    usage: 'query <name> <kind> [--path P] [--detail]',
    args: [['name', 'session to query'], ['kind', 'ctx | report | bust | files | filePeek | fileDiff']],
    flags: [
      ['--path P', 'file path (filePeek / fileDiff)'],
      ['--detail', 'expanded payload where the kind supports it'],
    ],
    examples: ['clodexctl query bob report', 'clodexctl query bob filePeek --path src/main.js'],
    notes: ['Output is always JSON — these are structured telemetry payloads with no compact human form.'],
  },

  {
    name: 'use', group: 'nodes',
    summary: 'switch the current node (kubectl use-context)',
    usage: 'use node <name>',
    args: [['resource', 'node — the only usable resource'], ['name', 'a node the contexts file already knows']],
    examples: ['clodexctl use node home', 'clodexctl get nodes --current'],
    notes: [
      'The nodes themselves are managed with the ordinary resource verbs: get nodes, describe node, create node, delete node.',
      'A node is a LOCAL record in ~/.clodex/cli/contexts.json (0600 — it holds tokens; a loose mode warns on read). Nothing about it is served by a node over the wire, so no node verb needs a reachable engine.',
      'The current node is what every other verb talks to unless --ctx/--url/--token (or CLODEX_URL/CLODEX_TOKEN) overrides it.',
    ],
  },

  // ── deploy ─────────────────────────────────────────────────────────────
  {
    name: 'deploy', group: 'deploy',
    summary: 'install/UPDATE a headless node (ssh, ssm, docker, helm, or fargate)',
    usage: 'deploy node <name> (--ssh user@host | --ssm i-INSTANCE | --docker | --helm | --fargate) [flags]',
    subcommands: [
      ['--ssh user@host', 'ssh flavor — drives clodex-deploy.sh over ssh (installs the agent CLIs)'],
      ['--ssm i-INSTANCE', 'OS flavor over AWS SSM RunCommand — no ssh, no open ports'],
      ['--docker', 'a CONTAINER node — one docker run of the published image'],
      ['--helm', 'a KUBERNETES node — helm upgrade --install of the packaged chart'],
      ['--fargate', 'an AWS FARGATE node — cloudformation deploy of the packaged template'],
    ],
    flags: [
      ['--port N', 'wire port on the box (default 7900)'],
      ['--repo URL --branch B', 'source to install (default: the public Clodex repo, master) [ssh/ssm]'],
      ['--src DIR', 'clone folder on the target (default ~/wb-wrap-ui); nothing is pushed [ssh]'],
      ['--region R --profile P', 'AWS selectors [ssm]'],
      ['--image I / --tag T', 'container image / tag [docker]'],
      ['--env-file F', 'secrets file; a Docker node gets its wire token from it (token lines are mounted as files) [docker]'],
      ['--host ssh://u@box', 'run docker on a remote box (sets DOCKER_HOST) [docker]'],
      ['--volume V', 'extra docker volume — repeatable; one mounted on or above a state folder replaces its default volume [docker]'],
      ['--ssh-opt X', 'extra ssh option — repeatable [ssh]'],
      ['--web-page socket|port', 'where the node\'s web page listens on a Linux host: a socket file only the node\'s user can open, or a loopback port every account on the host can open (default: socket on a fresh install; an existing node keeps the kind its web.conf names; with no web.conf it gets the socket) [ssh]'],
      ['--wire-gate enroll|node-only|open', 'who can use the node\'s wire: with node-only a fresh Linux node makes a wire token, so other accounts on that host are refused; open records your choice to run without a token, so every local account on that host can use it; with enroll the client first pins the host\'s ssh key, installs over it, then reads the token and saves it with the pin in the context (no flag: a first deploy, under a context name that is new or with --force onto a context for another destination or port, works as enroll; any other run reads no token: a host with no installation makes its wire token and an existing installation is left as it is) [ssh]'],
      ['--namespace NS --kube-context C', 'target namespace (default clodex) / kube context (default: current) [helm]'],
      ['--chart PATH', 'chart to install (default: the packaged cli/deploy/helm/clodex) [helm]'],
      ['--set k=v / --values F', 'raw helm value passthrough (repeatable / a values file) [helm]'],
      ['--cluster NAME', 'ECS cluster (first deploy default: the stack name, which avoids a two-stack collision; over an existing stack the stack\'s value is kept) [fargate]'],
      ['--image URI --region R --profile P', 'container image / AWS selectors — region unset is resolved (AWS_REGION env, then profile), printed + pinned into the ctx (warns if unresolvable) [fargate]'],
      ['--use-bedrock', 'model access via the TaskRole — no oauth-token secret [fargate]'],
      ['--subnets IDs / --security-group ID', 'task ENI networking — comma list / one (first deploy default: auto-detected from the account\'s default VPC; over an existing stack the stack\'s value is kept) [fargate]'],
      ['--assign-public-ip E|D', 'ENABLED|DISABLED (first deploy default: ENABLED when subnets were auto-detected — default-VPC subnets are public; over an existing stack the stack\'s value is kept; explicit wins) [fargate]'],
      ['--persistent true|false', 'ECS Service (verified) vs infra-only run-task shape (first deploy default: true; over an existing stack the stack\'s value is kept) [fargate]'],
      ['--param KEY=VALUE', 'raw CloudFormation parameter override — repeatable; last value wins, incl. over verb-emitted keys [fargate]'],
      ['--token-file FILE', "claude oauth token into the stack's oauth-token secret (file://, never argv) [fargate]"],
      ['--ctx NAME', 'saved context name (default: the stack name) [fargate]'],
      ['--claude-token-file FILE', 'authenticate Claude on the box (never argv/logs) [ssh/ssm/helm]'],
      ['--no-wirescope', 'disable the wirescope proxy on the node (CLODEX_WIRESCOPE=off; Bedrock/Vertex nodes auto-disable it anyway) [ssh/ssm/docker/fargate]'],
      ['--wirescope', 'the typed opposite of --no-wirescope; the two together are refused (what it sends per flavor: see the notes) [ssh/ssm/fargate]'],
      ['--force-conflicts', 'take ownership of fields another manager owns [helm] — see the conflict note below'],
      ['--no-ctx', 'skip saving a context'],
      ['--force', 'overwrite an existing context on a name collision'],
      ['--dry-run', 'print what would run, do nothing'],
    ],
    examples: [
      'clodexctl deploy node box --ssh user@box --claude-token-file ./token',
      'clodexctl deploy node mybox --ssm i-0123456789abcdef0 --region us-west-2',
      'clodexctl deploy node edge --docker --host user@box --tag 3.5.2 --env-file ./auth.env',
      'clodexctl deploy node mynode --helm --namespace clodex --claude-token-file ./token',
      'clodexctl deploy node clodex-node --fargate --subnets subnet-a,subnet-b --security-group sg-x --token-file ./token',
    ],
    notes: [
      'Exactly one flavor flag is required: --ssh / --ssm / --docker / --helm / --fargate. The positional <name> is the saved context name (the helm release, the fargate stack), so it is never derived from the host — on --fargate it names the STACK and on --helm the RELEASE, and --ctx NAME overrides the context name it saves under.',
      'Re-running deploy on the same host is the UPDATE path — the installer is idempotent; a `deploy node <name> --helm` re-run is `helm upgrade` in place and REUSES the release\'s wire token (no rotation); an `--ssm` re-run onto an existing context needs --force (or `upgrade node <ctx>`), since it mints a new token.',
      'ssh: a first deploy without --wire-gate, or any deploy with --wire-gate enroll, reads the node\'s wire token when the install succeeds and made a new one in that run, and saves it with the ssh host key pin in the context once the check of it passes (without --force, a context of that name that appeared while the deploy ran is kept as it is); every other ssh run reads no token, and a context it rewrites for the same destination and port keeps the token and pin it held, except a token the node has replaced (see --wire-gate). ssm/helm store the wire token they minted. --claude-token-file rides the ssh stdin (ssh), the encrypted wire post-verify (ssm — NEVER via SSM params/CloudTrail), or a 0600 tempfile into helm --set-file (helm — only PATHS in argv). fargate takes --token-file (file:// into the stack\'s oauth-token secret, never argv; --use-bedrock skips it).',
      'helm verifies laptop-side through the real `kubectl port-forward` transport and saves a typed {kubectl: svc/<name>} context. -o json emits NDJSON (one object per ::marker/step).',
      'helm re-runs CARRY FORWARD your prior --set/--values/--port: they are read back off the release (`helm get values`, user-supplied only) and re-applied, so an explicit pin survives. Precedence is chart defaults < carried-forward < this run\'s flags; the carried keys are named in the output. Not `--reuse-values` — that would also freeze the chart\'s own defaults, including the image tag.',
      'fargate runs `aws cloudformation deploy` of the packaged cli/deploy/clodex-fargate.yaml (create OR idempotent update), then reads the stack\'s self-minted wire token into a typed {ssm-ecs CLUSTER/<stack>-node} context. Unless all five of --cluster, --persistent, --subnets, --security-group and --assign-public-ip are typed, it first reads the stack with describe-stacks, before any detection and on --dry-run too. Over a stack that already exists, each of the five that is not typed takes the value the stack reports, with no detection and no default, and a typed flag wins. Each kept value prints a "stack: … [kept from the stack]" line, and a stack that was found prints one note that a replaced task starts without its sessions and local state. If the stack does not report one of the five that is not typed, the run stops before anything changes and names each missing parameter with its flag; a read that fails for any reason other than that the stack does not exist stops it too. No secret value ever rides argv: the wire token is the STACK\'s (read into memory, never rotated on re-run) and --token-file rides file:// into put-secret-value (--use-bedrock skips the oauth secret entirely). A persistent stack (default) adds an ECS Service and is verified over the SSM tunnel; --persistent false is infra-only (prints the run-task command, skips verify).',
      '[helm] "Apply failed with N conflicts" means someone changed a field OUT OF BAND (`kubectl edit`/`patch`), which permanently claimed it — and a release that applies server-side may not change a field it does not own. Re-running cannot help; the error names the owning manager and field. Either revert the out-of-band change, or re-run with --force-conflicts to take the field. Check first that the owner is not a controller entitled to it (an HPA on replicas, a sidecar injector) — forcing takes the field from that too, which is why it is opt-in. Whether a release applies server-side is per-RELEASE, inherited from the helm that installed it: `helm get metadata <release> -n <ns>`.',
      '--no-wirescope writes CLODEX_WIRESCOPE=off into the node env (systemd drop-in on ssh/ssm, -e on docker); helm uses the chart value instead (--set wirescope.enabled=false) and fargate the DisableWirescope stack parameter. Nodes with CLAUDE_CODE_USE_BEDROCK/VERTEX in the node env auto-disable wirescope regardless. --wirescope is the typed opposite of --no-wirescope, and the two together are refused. On ssh/ssm it sends CLODEX_NO_WIRESCOPE=0 to the installer, which removes the off drop-in from a Linux host that holds it. With neither flag, an ssh/ssm run leaves the drop-in of a Linux host as it is: one that holds it keeps it, one that holds none gets none. With or without a flag, a wirescope.conf that is not the file the installer writes, or that the node\'s user may not open, stops the run with wirescope-dropin-unrecognized. On fargate --wirescope sends the stack parameter DisableWirescope=false. docker refuses it; helm ignores it and names the chart value (--set wirescope.enabled=true).',
    ],
  },

  // ── undeploy ───────────────────────────────────────────────────────────
  {
    name: 'undeploy', group: 'deploy',
    summary: 'tear down a node deployed with `deploy` (fargate, helm, or docker)',
    usage: 'undeploy node <name> [--keep-data [--drop-unmounted]] [flags]',
    args: [['name', 'the saved context name (its record says which teardown to run)']],
    flags: [
      ['--fargate | --helm | --docker', 'force the flavor when the context does not record one'],
      ['--force', 'skip the type-the-name confirmation (required in -o json|yaml/non-TTY)'],
      ['--keep-ctx', 'do not remove the saved context'],
      ['--dry-run', 'print every command that would run; execute nothing destructive'],
      ['--region R --profile P', 'AWS selectors (default: the ctx\'s pinned region/profile, else aws default) [fargate]'],
      ['--wait', 'poll until the stack reaches DELETE_COMPLETE (default: return once deletion starts) [fargate]'],
      ['--namespace NS --kube-context C', 'target namespace (default clodex) / kube context [helm]'],
      ['--host ssh://u@box', 'run docker on a remote box (sets DOCKER_HOST) [docker]'],
      ['--keep-data', 'keep the PVC, or the docker node\'s state volumes (default: delete them for a full teardown) [helm/docker]'],
      ['--drop-unmounted', 'with --keep-data: go on although some state folders exist only inside the container and are deleted with it [docker]'],
    ],
    examples: [
      'clodexctl undeploy node clodex-node --wait',
      'clodexctl undeploy node mynode --keep-data',
      'clodexctl undeploy node mybox --host ssh://user@box',
    ],
    notes: [
      'The whole teardown is READ FROM THE CONTEXT record (`deploy.flavor` and friends, stamped by deploy), exactly as `upgrade` reads it: fargate deletes the CloudFormation stack (stray tasks stopped first), helm is `helm uninstall` + the StatefulSet PVC, docker is `docker rm -f` + the node\'s named state volumes. The record also names the TARGET and where it lives — the fargate `stack` (which differs from the context name whenever deploy was given --ctx), the helm `release`/`namespace`/`kubeContext`, the docker `dockerHost` — so a flag is needed only to override one. A context that records no flavor is refused by name and takes --fargate|--helm|--docker to force it; a FORCED flavor tears down the NAME YOU TYPED rather than the record\'s target, and says so when the record names a different one (the record is still read for region/profile when its flavor matches). An ssh/ssm record is not supported (teardown needs an uninstall mode in the byte-pinned installer catalog — a separate task); remove those by hand: `systemctl --user disable --now clodex.service` on the node.',
      'Context cleanup removes only the contexts that point at what was torn down: helm the same release, namespace and kube context; docker the same container and docker host. A context that merely shares the name keeps its token.',
      'Teardown is DESTRUCTIVE and confirm-by-default: it previews what dies, then prompts for the exact name; --force skips the prompt (scripts). --dry-run and -o json without --force in a non-TTY refuse rather than silently destroy.',
      'DATA doctrine: a full teardown removes the persistent store too — helm\'s StatefulSet PVC (survives `helm uninstall` by k8s design) and docker\'s named state volumes (they survive `docker rm -f`): the settings folder, .clodex, .claude, .codex, .config, .local/share and work. --keep-data opts out and names what was kept. A docker container deployed by an older clodexctl has only the settings folder on a volume: undeploy names the folders that exist only inside it, with the commands to copy them out and back, and --keep-data refuses there unless --drop-unmounted is given. fargate is stateless (nothing to keep).',
      'fargate resolves the region flag > the record\'s pinned region (deploy pins it) > the ctx\'s ssm half > aws default, stops any stray (non-service) tasks that would block cluster teardown, then `delete-stack`. Secrets enter Secrets Manager\'s recovery window (gone in 7–30 days). A pre-existing --cluster the stack did not create is never deleted.',
    ],
  },

  {
    name: 'upgrade', group: 'deploy',
    summary: 'move an EXISTING node to a new version (routes on how it was deployed)',
    usage: 'upgrade node [ctx] [--tag T | --image URI] [--dry-run] [--force] [--cut-jobs] [--web-page socket|port] [--wirescope | --no-wirescope] [-o json|yaml]',
    args: [['ctx', 'context to upgrade (else the current/--ctx context)']],
    flags: [
      ['--cut-jobs', 'upgrade even while the node runs suite jobs (they are cut)'],
      ['--tag T', 'target version [helm/fargate] — beats the packaged pin AND a carried image.tag'],
      ['--image URI', 'full image reference, incl. a repo@sha256:… digest [helm/fargate]; on helm it needs a tag or a digest'],
      ['--force', 're-run even when already at the target; run an implicit downgrade that is otherwise refused [helm/fargate]; also repairs a node that is not answering [ssh/ssm]'],
      ['--dry-run', 'print the plan and the flavor\'s own dry-run; touch nothing'],
      ['--branch B', 'the version knob for the source-installed flavors [ssh/ssm]'],
      ['--web-page socket|port', 'move the node\'s web page to a socket file, or back to a loopback port (default: it stays where it is) [ssh]'],
      ['--wirescope | --no-wirescope', 'remove the node\'s wirescope off switch, or write it; with neither flag a Linux host (ssh/ssm) keeps what it holds [ssh/ssm/fargate]'],
      ['--cluster, --persistent, …', '--cluster, --persistent, --subnets, --security-group, --assign-public-ip: supplies a value the stack does not report, and replaces one it does [fargate]'],
      ['--force-conflicts', 'take ownership of fields another manager owns [helm] — see the conflict note below'],
    ],
    examples: [
      'clodexctl upgrade node mynode',
      'clodexctl upgrade node mynode --tag 4.6.0 --dry-run',
      'clodexctl upgrade node clodex-node --image ghcr.io/you/clodex@sha256:abc…',
    ],
    notes: [
      'Before the flavor\'s deploy runs, reads the node\'s GET /api/testjobs: a node running suite jobs is refused with their count unless --cut-jobs. Nothing stops new jobs arriving between that read and the upgrade. A node that cannot be reached, or does not serve the route, is upgraded anyway with one line saying its activity could not be read; --dry-run skips the read.',
      'Routes on the context\'s STORED deploy flavor, never on its transport — an ssh deploy and a remote `deploy node --docker` save byte-identical entries, so sniffing would be a guess. A context written before clodexctl recorded that (or by a NEWER clodexctl, with a flavor this build cannot route) is refused by name, saying to re-run the flavor\'s own deploy; every other verb keeps working with it.',
      'REFUSES TO CREATE: helm probes `helm status`, fargate `describe-stacks`, and the source-installed flavors treat a node that does not answer as unconfirmed (--force installs anyway). An upgrade against something that is not there is an error, not a silent install.',
      'Reports what it is moving FROM (the node\'s live `hello.version` — never a stored guess) and TO (the version this clodexctl SHIPS, read from the packaged chart/template, unless --tag/--image, --set image.tag [helm] or --param ImageUri=… [fargate] overrides), and no-ops when they are equal (--force re-runs).',
      'An implicit downgrade (no version named, and the shipped target is older than the node) is refused; --force runs it. A named downgrade runs with a warning. After a helm or fargate run, a node that answers another version than the target fails the upgrade.',
      'It delegates to the flavor\'s own deploy verb rather than reimplementing it — so a helm upgrade keeps the release\'s wire token, preserves its claude auth, and carries every prior --set/--values forward (an explicit --tag on this run still beats a carried image.tag). fargate always passes ImageUri explicitly: omitting it makes CloudFormation reuse the prior value and report SUCCESS — a silent no-op that looks like it worked. On fargate it reads the stack once and sends the cluster name, persistence, subnets, security group and public-address setting again; a value the stack does not report, and whose flag is not typed, stops the upgrade before the node is probed or a secret is read, naming the flag to pass. An upgrade prints no kept line and no note line.',
      'The source-installed flavors (ssh/ssm) track a BRANCH and deploy no pinned artifact, so they have no target version and never no-op. Flags a context does not store REVERT on a re-run (--repo, --branch, --src, --ssh-opt, --claude-token-file) — they are named before anything runs, so pass them again if you set them. the `--ssm` deploy also MINTS A FRESH WIRE TOKEN each run: an ssm upgrade ROTATES the token, and any other holder of the old one stops being able to reach the node.',
      'docker is deliberately NOT upgradable: a container is remove-and-recreate, and the recreate needs run arguments a context does not store (--env-file, --volume) and must not recover — reading them back from `docker inspect` would spell resolved secrets into argv. It refuses with the two-step `undeploy node <name> --keep-data` / `deploy node <name> --docker` path instead.',
      '[helm] "Apply failed with N conflicts" means someone changed a field OUT OF BAND (`kubectl edit`/`patch`), which permanently claimed it — and a release that applies server-side may not change a field it does not own. Re-running cannot help; the error names the owning manager and field. Either revert the out-of-band change, or re-run with --force-conflicts to take the field. Check first that the owner is not a controller entitled to it (an HPA on replicas, a sidecar injector) — forcing takes the field from that too, which is why it is opt-in. Whether a release applies server-side is per-RELEASE, inherited from the helm that installed it: `helm get metadata <release> -n <ns>`.',
    ],
  },

  // ── plumbing ───────────────────────────────────────────────────────────
  {
    name: 'dm', group: 'plumbing',
    summary: 'DM an agent, fire-and-forget',
    usage: 'dm <name> <text…> [-o json|yaml]',
    args: [['name', 'target agent'], ['text…', 'the message']],
    examples: ['clodexctl dm bob "status?"'],
    notes: [
      'Fire-and-forget only — it returns as soon as the node accepts the message. To send and WAIT for the reply use `exec <name> <text…>`, which is this POST plus the turn-end wait.',
      '--wait is not a flag here and is a usage error naming exec.',
    ],
  },
  {
    name: 'input', group: 'plumbing',
    summary: 'raw keystrokes into a session (no wait, no guardrail)',
    usage: 'input <name> <text…> [--no-enter] [-o json|yaml]',
    args: [['name', 'target session'], ['text…', 'keystrokes to send']],
    flags: [['--no-enter', 'post the text verbatim (default appends Enter/\\r)']],
    examples: ['clodexctl input bob "yes"', 'clodexctl input bob $\'\\x1b[A\' --no-enter'],
    notes: [
      'The deliberate LOW-LEVEL channel — no agent guardrail. Acquires + releases control around the write. "Send a command" means run it, so Enter is appended unless --no-enter (partial input / key sequences).',
    ],
  },
  {
    name: 'port-forward', group: 'plumbing',
    summary: 'a foreground tunnel to ANY remote port on the node',
    usage: 'port-forward LOCAL:REMOTE [--probe-http]',
    args: [['LOCAL:REMOTE', 'local port : remote port (or `web` for the web-GUI port)']],
    flags: [['--probe-http', 'add the keep-alive HTTP probe (catches a silently dead data channel)']],
    examples: ['clodexctl port-forward 8080:7900', 'clodexctl port-forward 9000:web --probe-http'],
    notes: [
      '`web` is the friendly shortcut for the common case; this is the general plumbing over whatever transport the context carries (ssh -L / ssm / kubectl / gcloud IAP / az bastion / custom {port} argv).',
      'Prints the local address once it is up, then HOLDS — Ctrl-C exits 0. LOCAL binds 127.0.0.1 only. Single-shot: a dropped tunnel exits 3 with the child\'s stderr (no reconnect — the consumer retries).',
      'A url (direct) context has no tunnel → usage error. Non-TTY OK.',
    ],
  },
];

// ── groups (ordered) ─────────────────────────────────────────────────────────
const GROUPS = [
  ['daily', 'DAILY'],
  ['sessions', 'SESSIONS'],
  ['nodes', 'NODES'],
  ['deploy', 'DEPLOY'],
  ['plumbing', 'PLUMBING (prefer `exec` — these are the raw paths it routes over)'],
];

const BY_NAME = new Map(VERB_REGISTRY.map((e) => [e.name, e]));

// Resolve a token users type to a registry entry, on the top-level name only.
function resolveEntry(token) {
  return BY_NAME.get(token) || null;
}

// ── renderers ────────────────────────────────────────────────────────────────

// The grouped top-level index: a MAP, not a manual. One line per verb.
function renderIndex() {
  const lines = [];
  lines.push('clodexctl — a text client for the Clodex engine wire (kubectl-for-Clodex)');
  lines.push('');
  lines.push('USAGE');
  lines.push('  clodexctl [global flags] <verb> [args] [flags]');
  const width = Math.max(...VERB_REGISTRY.map((e) => e.name.length));
  for (const [id, title] of GROUPS) {
    lines.push('');
    lines.push(title);
    for (const e of VERB_REGISTRY.filter((v) => v.group === id)) {
      lines.push(`  ${e.name.padEnd(width)}  ${e.summary}`);
    }
  }
  lines.push('');
  lines.push('GLOBAL FLAGS (any verb)');
  lines.push('  --ctx NAME               talk to a named node (overrides the current one)');
  lines.push('  --url URL --token T      one-shot direct node (no file needed)');
  lines.push('  -o json|yaml             machine-stable output on read verbs');
  lines.push('  -h, --help   -V, --version');
  lines.push('');
  lines.push('ENV (between file and flags; flags win; ignored with --ctx)   CLODEX_URL   CLODEX_TOKEN');
  lines.push('');
  lines.push('EXIT CODES  0 ok · 1 server · 2 usage · 3 connect · 4 auth · 5 not found');
  lines.push('');
  lines.push('  clodexctl help <verb>    full detail for a verb (usage/flags/examples/notes)');
  lines.push('');
  lines.push('The token travels only as an Authorization: Bearer header — never in argv,');
  lines.push('URLs, or logs.');
  return lines.join('\n');
}

// The full per-verb view: usage / arguments / subcommands / flags / examples /
// notes — every section rendered only when the entry populates it.
function renderVerb(e) {
  const lines = [];
  lines.push(`${e.name} — ${e.summary}`);
  lines.push('');
  lines.push('USAGE');
  for (const u of [].concat(e.usage)) lines.push(`  clodexctl ${u}`);
  const section = (title, rows) => {
    if (!rows || !rows.length) return;
    lines.push('');
    lines.push(title);
    const w = Math.max(...rows.map((r) => r[0].length));
    for (const [k, v] of rows) lines.push(`  ${k.padEnd(w)}  ${v}`);
  };
  section('ARGUMENTS', e.args);
  section('SUBCOMMANDS', e.subcommands);
  section('FLAGS', e.flags);
  if (e.examples && e.examples.length) {
    lines.push('');
    lines.push('EXAMPLES');
    for (const ex of e.examples) lines.push(`  ${ex}`);
  }
  if (e.notes && e.notes.length) {
    lines.push('');
    lines.push('NOTES');
    for (const n of e.notes) lines.push(`  - ${n}`);
  }
  lines.push('');
  lines.push('Global flags (--ctx/--url/--token/-o json|yaml) and exit codes: clodexctl --help');
  return lines.join('\n');
}

// A cheap edit distance for the unknown-verb near-miss hint (same spirit as the
// sessionType near-miss aid: name the candidates rather than fail blind).
function editDistance(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...new Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
    }
  }
  return d[m][n];
}

function nearest(token) {
  let best = null, bestD = Infinity;
  for (const e of VERB_REGISTRY) {
    const dist = editDistance(token, e.name);
    if (dist < bestD) { bestD = dist; best = e.name; }
  }
  // Only suggest a genuinely-close match (guard against a wild miss suggesting
  // something unrelated). Threshold scales a little with the typed length.
  return bestD <= Math.max(2, Math.ceil(token.length / 3)) ? best : null;
}

// help(tokens) → { text, code }. The single entry both `help <verb…>` and
// `<verb> --help` route through (and the bare index for []).
//   []            → the grouped index (OK)
//   known verb    → the per-verb view (OK)
//   unknown verb  → usage + nearest-match hint (USAGE)
function help(tokens) {
  const list = Array.isArray(tokens) ? tokens : [];
  const first = list[0];
  if (!first || first === 'help') return { text: renderIndex(), code: EXIT.OK };
  const entry = resolveEntry(first);
  if (entry) return { text: renderVerb(entry), code: EXIT.OK };
  const hint = nearest(first);
  const suffix = hint ? ` — did you mean \`${hint}\`?` : '';
  return {
    text: `clodexctl: no help for "${first}"${suffix}\nRun \`clodexctl help\` for the list of verbs.`,
    code: EXIT.USAGE,
  };
}

module.exports = { help, renderIndex, renderVerb, VERSION, VERB_REGISTRY, GROUPS, resolveEntry, nearest };
