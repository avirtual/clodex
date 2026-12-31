# Teams — standing one up on your own project

A **team** is a lead agent, one or more implementer seats, and a ticket loop
that carries a spec from the lead to a working branch and back. The engine
itself is project-neutral: tickets, git worktrees, branch-per-ticket, spawn,
review, escalation and merge-forward know nothing about Clodex. The five
shipped role prompts describe how a lead, a hand, a scout, a page scout and a
reviewer *behave*, and name no repository, no test command and no file of ours.

So most of a working team arrives for free. What does not — the handful of
things that are inherently *your project's* — is what this document is about.
Each one is either defaulted, or is a **named file the app tells you to write**.

> Reading order: this is the operator-facing guide. `docs/architecture.md` says
> where the code lives; the modules named here are `team-manifest.js` (the
> manifest schema and its stock role definitions), `team-tickets.js` (the ticket
> loop) and `team-root-expand.js` (the `${TEAM_ROOT}` token).

## What `Create Team…` gives you

From the Teams menu, `Create Team…` writes
`~/.clodex/teams/<name>/team.json` — a small data file:

```json
{
  "version": 3,
  "lead": "<name>-lead",
  "root": "/absolute/path/to/your/project",
  "kit": "default",
  "roles": {
    "lead":       { "prompt": "lead", "template": "lead" },
    "hand":       { "prompt": "hand", "template": "hand", "dispatch": "worktree" },
    "scout":      { "prompt": "scout", "template": "scout", "dispatch": "spawn" },
    "page-scout": { "prompt": "page-scout", "template": "page-scout", "dispatch": "spawn" },
    "reviewer":   { "prompt": "reviewer", "template": "clodex-team-reviewer" }
  }
}
```

That is the whole team (each role's `brief` elided). `root` must be absolute — a relative root would resolve
against whatever directory the app happens to be in. A role carries at most
`prompt` (which system prompt briefs the seat — or, when the template names one
of its own, which prompt is appended after the team block; see *How a role finds
its prompt*), `template` (which template
shapes the seat: model, tools, grants, cwd — resolved against
`~/.clodex/teams/<name>/templates/` first, then the shared library), `brief`
(one line about the role, shown in the roster) and `dispatch` (what a ticket for this role
does: `standing` delivers to the live seat, `spawn` mints a one-shot seat in
the shared checkout, `worktree` mints a one-shot seat on its own branch in its
own git worktree). The template's `mcpServers`, `execCommands` and privileged
`extraArgs` flags (`--settings`, `--dangerously-skip-permissions`,
`--permission-mode`, `--mcp-config`, `--add-dir` and the other CLIs' bypass
flags) are set in the app's template editor (`templates:saveTeam`). A lead's
`template-save` keeps the exec commands, plugin intents and flags the lead holds or the operator
marked "may grant" for it (the seat record's `grantable`, set only in the app),
strips the rest and names each one; holding a grant implies being able to grant it. A lead running with bypass and no credential sandbox or shell denylist may also grant its own team's exec commands without holding them; library commands need hold or "may grant".
Ticket and review seats the lead dispatches get the same clamp at spawn, so a revoked grant or a hand-edited
template file never reaches them; flags that only narrow a seat (`--disallowedTools`, `--permission-mode plan|default|manual|dontAsk`, the seat's read-only cap) are always kept, a posture flag also when the lead holds the bypass flag, and the dispatch ack
names every drop. A `role-set lead` onto a template granting more than the lead's seat holds is refused.
`protectCredentials` and `disabledTools` are never removed or shortened by a seat's save: where the
template of that stem (the team's copy, else the library one it shadows) carries one, a save that
does not name it keeps it and the reply says so, and a save naming a value that is not a list or
drops an entry is refused. Adding entries is accepted. Only the operator loosens them, in the app or
by editing the file. A `model:` or `effort:` derive follows the same rule.
Any other saver's `template-save` strips them all and keeps the stored values; a `model:` or
`effort:` derive copies the base template's exec grants and flags but not its
`mcpServers`. Reviewer seats load no `mcpServers`. An `[agent:spawn]` child gets
the template's exec grants only where its spawner holds them or, as its team lead, may grant them, and `mcpServers` only where it holds them (except the lead role below),
is refused a privileged flag and value its spawner's own args (or a lead's may-grant flags) lack, inherits the
spawner's `protectCredentials` (a Codex or Muse child that would inherit a non-empty list is refused, since only Claude and clodent seats enforce it), and takes a `template:<path>` only from under
`~/.clodex/library/templates/` or the team's `templates/` dir. A clodent template that wants plan mode spells it
`--read-only`: `--permission-mode` is a privileged flag, refused when the spawner's args lack it.
A seat-spawned child also inherits its spawner's `disabledTools`, `denyBuiltins` and `shellDeny` on top of the template's, and the spawn reply names the tools and agents added beyond the template (shell rules by count only); the operator door inherits none.

The `Create Team…` dialog also has **Run this team in a sandbox box** (see *Team sandbox*).
In the New Session dialog, ticking the **Team** box with no team at the working
directory creates one, with the session as its lead. With exactly one there, it joins as a
custom role (an append prompt from your library), or creates a second team sharing
the root. Joining as `hand` works only when that role's `dispatch` is `standing`;
the default `worktree` hand is refused, because tickets mint its seats. Neither
dialog offers a kit choice; both seed `default`.

`[agent:spawn name:<name>-lead cwd:<root>]` with no `template:` boots the lead
on the lead role's template, which the kit picks (`clodex-team-lead` in the
clodex kit, `lead` in the default kit) — `claude-opus-5-6[1m]`, every skill off,
`clodex-team` + `clodex-monitor` + `clodex-run-tests` granted, `spawn` and probes (the `scratch` intent) on and
the privileged intents off (the Codex and Muse lead templates get no probes; a lead
that already exists keeps the grants it has stored). Those grants and the template's `mcpServers` ride
through whole only when the spawner holds the `team-create` intent (which is how
`[agent:team create]` spawns its lead); from any other seat they are intersected
with the spawner's own, and the reply warns when `clodex-team` is lost. A team created before that stem was recorded on the
role has no `lead.template` line and reaches `clodex-team-lead` by default. Want
another shape: pass an explicit `template:` on the spawn, which always wins, edit
the template the lead row names (its **Open** button in the app's team editor;
the row itself is read-only there), or set `roles.lead.template` in `team.json`
by hand.

A seat's team and role are a row in the team's `roster.json`. The loop writes the
row for every seat it mints, `team create` and `set-lead` write the lead's, and a
spawn by name — `<team>-<role>`, or the team's `lead` — writes one when the
spawner is on that team or the root's team is unique. The template is a shape,
not a binding: spawning `helm-hand` on the `hand` template binds no role, and the
spawn reply says so. A lead adopts an existing seat with
`[agent:team bind <seat> <role>]`; that needs the operator's team-create grant on
the lead, and binding never changes the seat's exec grants, template or
credentials — it adds a row. `[agent:team unbind <seat>]` drops the row (refused
for the lead and for a seat holding an open ticket), and `[agent:team roster]`
lists the rows and any quarantined file. A seat is on one roster at a time: a
bind refuses a seat another team holds, naming that team and role. A malformed
`roster.json`, or a row naming a role team.json no longer has, is renamed
`roster.json.bad-<ts>` and every seat it named is on no team until bound again.
A `roster.json` that exists but cannot be opened is left as it is: one error is
logged with the team's name, no roster is synthesised for it at start, and the
file is read again on each use. Until it reads, its rows are unknown:
`[agent:team roster]` lists none, a bind on that team is refused (a new ticket
seat or a name-inferred seat gets no row), and unbind, rename, delete and the
stale-row prune leave the file alone. A seat it names may resolve by cwd or be
bound by another team meanwhile.

With that file alone you have a working loop: the lead writes a ticket with
`[agent:task add hand] <spec>`, `[agent:task start <id>]` mints a branch and a
worktree, spawns a hand seat in it and delivers the spec — or
`[agent:task add hand start] <spec>` does both in one intent, replying with the
new id already started (an add whose first line matches an open ticket's title
is refused unless the head line carries `dup`, which opens a second ticket with
a title an open one already carries); the hand commits and
closes the ticket; the loop verifies the branch and escalates or reviews.
A verify step interrupted by a host restart resumes at the next boot, and so does one a waiting restart deferred (see the host hold under the test runner below).

Everything below is what you add so that loop is *productive* on your code.

## What a team directory holds

`team.json` is one file in a directory the team owns outright:

```
~/.clodex/teams/<name>/
  team.json                 lead, root, roles
  roster.json               which seats are on the team, and as what role
  prompts/system/<stem>.md  role prompts the team owns
  prompts/append/<stem>.md  project knowledge the team owns
  templates/<stem>.json     seat templates the team owns
  exec/<name>.json          exec grants the team owns
  box/Dockerfile            the team's test-box definition (Team sandbox ▸ Box definition)
  box/box.json              its rev, definition hash, ancestry and prior definitions
  cost.jsonl                what the team has spent, append-only
  cost-cursor.json          per standing seat: what has been booked already
  runner-box.json           per runner: since when it has had no usable box for the definition
```

`cost.jsonl` is one JSON row per event, in three kinds. A `ticket` row is
appended as a ticket closes, beside the `COST.json` written into its task dir; a
`review` row per review round, beside its `REVIEW-COST.jsonl`. A `seat` row is
the one kind with no close behind it: a STANDING seat — one you dispatch to by
name, working ticket after ticket — has no ticket end, so it books what it has
spent since its last row at three boundaries instead: the session ending,
a `/clear`, and a compact. Each of those books the DELTA, which is what
`cost-cursor.json` remembers; a boundary that spent nothing writes no row. The cursor books per session id, so a re-spawned seat or an aged-out session never hides spend.

A ticket seat and a reviewer never write `seat` rows — their spend is already
booked once by the close. Read the file back with
`[agent:exec clodex-team] {"action":"cost","agent":"<you>"}`, or
`{"action":"cost","target":"t42","agent":"<you>"}` for one ticket's hand and
review split; the rollup counts the newest close per ticket. The tickets board
shows the same figures per row.

The loop's own data is *not* here: `tickets.json` and the loop's own files for each
ticket are keyed to the PROJECT, not the team, and live under
`~/.clodex/projects/<leaf>-<hash>/` (`clodex-paths.js` `projectDirFor`, joined
with the spec's `tasks/…` pointer by `team-cost.js` `resolveTaskDir`). A pointer
that names a file means that file's folder. One project can be worked by several
teams, and a board that moved with the team would split its own history. Where the
work folder is apart, the seat's files for a ticket are not there but in
`<work folder>/<leaf>-<hash>/tasks/<task>/` (see "Where a seat's task files are").

The files the loop itself writes there (diffs, verdicts, cost records, snapshots,
the merge message, a failed suite's output) go through `ticket-files.js`. A write is
refused when a folder between the project's folder and the task dir is a symbolic
link. Content is written beside the final name and renamed over it, so a link or a
second hard link at that name is replaced and never written through; the one
appended file, `REVIEW-COST.jsonl`, is refused in that case. A refused write has the
effect of a failed one (a diff that was refused gets no reviewer) and one log line
with its reason. The board (`tickets.json`, its archive and the archive's meta file) is
written by the same two rules, from the store and from the tickets-viewer plugin, but
without the folder check. `_hostTicketDir` in team-tickets.js answers where the loop writes,
`_seatTicketDir` where the seat's files are; the two differ on a host where the work
folder is apart and are the same folder inside a box. Where they differ, a `TASK DIR:` line, a
hold notice, a replay and a rework prefix name the seat's folder, and an absolute
pointer below any project's folder, in the data folder or in the work root, keeps that
project and means the same relative path on both sides. Whether a pointer names a file
is then read from the seat's side.
The loop's own files stay in the data folder, so a text that points at one of them
(a diff, a verdict, a suite's output) names that folder on both layouts.

Every write of the board through the app's ticket store is also a change
event: `ticket-events.js` compares each saved board with the last one it saw
for that project and reports every newly appended ticket event — `kind`, `by`,
`at`, its scalars, and the ticket's `state`, `assignee`, `title` and team — to
whatever subscribed in the engine, so nothing has to poll `tickets.json`. A
write that bypasses the store (the tickets-viewer plugin's own edits, the
`tickets-migrate.js` pass on its separate store instance) is not reported
when it happens; an event it appended surfaces with the next store write.

One rule covers all four kinds: a name written without a colon — a role's
`prompt`, its `template`, an `appendPromptFiles` stem, an `execCommands` name —
resolves against this directory first and the shared library second. A name
*with* a colon is a plugin ref (`<plugin>:<stem>`) and never looks here. Team
preflight (the roles popover) says which names resolved to the team's own
copies, and for a role with a protect list that runs the Claude CLI whether the
installed CLI is the one the seat sandbox was measured with. Create and role-add copy the role's stock template to
`templates/<role>.json` in the team dir and point the role at it, so a team edits
its own file; the library copy is what the NEXT team starts from. The role's
stock system prompt is copied the same way, to `prompts/system/<role>.md`. Both
copies are the team's fork and stop receiving upstream fixes. A team that wants
the library's current version first repoints the role at a stem the library
holds, then deletes its copy (from the Prompts drawer's Team group for a
prompt). Without the repoint the role still names its own stem (`hand`), which
the library does not have, and its seats boot without the role prompt. The stock
stems are `clodex-team-<role>`: for the hand, `[agent:team role-set hand
prompt:clodex-team-hand template:clodex-team-hand]` or the role's editor. The
`lead` and `reviewer` rows take neither there (bar the reviewer's template), so
edit `team.json`. On a `default`-kit team those stems are the `clodex` profile,
since kit folders are not searched at boot. The Library
menu lists both kinds under a **Team &lt;name&gt;** heading too, below the library
rows and above the plugin ones, and a row there opens the team's copy in the
editor rather than the library file it was forked from.

A team's own template is reachable by naming it — from a role's `template`, from
`[agent:spawn … template:<stem>]` by a seat inside the team — and is not listed
machine-wide in the New Session dialog or the library drawers. The same goes for
a reviewer template: name it in the reviewer role, since the reviewer's
prefix-based discovery reads the library only.

What is seeded for you under `teams/` is the two copies above: creating a team
writes `team.json`, a `templates/<role>.json` per role whose named template is
installed in the library, a `prompts/system/<role>.md` per role whose named
prompt is, and the kit's `exec/*.json` into the team's `exec/`, and stops. Every
other piece its manifest names — append prompts, any exec def the kit does not
carry — is served by the shared library until you ask otherwise, and so is a
template or prompt whose stem the library does not carry: the copy is skipped
and the role keeps naming the stem. What fills the rest of the directory is
**Gather**, and only when you ask for it.

### Where a seat's task files are

The work folder is beside the data folder, at the data folder's path plus `-work`
(`~/.clodex-work` for `~/.clodex`). `CLODEX_WORK_ROOT`, set in the environment the
host is started with, names another place: the work folder is then a subfolder of it
named after the data folder, and the named folder must already exist. Inside a
container made from the published image (`CLODEX_IN_SANDBOX=1`, a "box") there is
one folder and nothing is apart, unless `CLODEX_WORK_ROOT` is set there. This applies
to every team, whether its roles list paths to protect or not (for what a seat's
sandbox denies, see "protectCredentials (Claude-seat credential hardening)" in
[sessions.md](sessions.md)). The start log names what is in use:
`seat work folder layout: <one folder|apart> (source: <box|default|override>)`.

- **Nothing is carried over.** Clodex moves, copies and links no file. What a seat
  wrote earlier stays in the data folder. A ticket whose earlier files are there is
  told both places. A report ticket whose old folder holds seat files is held once at
  its close with both paths, and the next close reviews the seat's folder alone.
- **Changing `CLODEX_WORK_ROOT` later** is another move of the same kind: nothing is
  carried over, and the two notices above look only in the data folder.
- **An unusable folder** (not a folder, a dead link, another owner, writable by group
  or others, a missing parent, not creatable or readable, or a place Clodex refuses):
  the host starts, the operator gets one inbox note per reason, and a ticket's start
  or assignment to a local seat is refused with a sentence that names the folder and
  the remedy. Running seats, the board and cancel keep working. After the repair the
  next attempt goes through, with no restart. The exception: the host does not start
  on a `CLODEX_WORK_ROOT` that is relative, a dead link or a refused place.
- **A working folder inside the data folder** (macOS): a ticket's start or assignment,
  or a rework, that would make a seat of a role with a protect list there is refused with
  the reason, because such a seat cannot write in the data folder.
- A host whose data folder lies inside its settings folder has no usable default and
  needs `CLODEX_WORK_ROOT`.

### Kits — which profile a new team is seeded from

A kit is a team directory in miniature, under `~/.clodex/library/kits/<kit>/`:
`kit.json` (a description and a `roles` map shaped exactly like `team.json`'s),
plus `templates/`, `prompts/system/` and optionally `exec/`.
Two ship. `default` builds the team on your own Claude Code — the hand
keeps your plugins and builtin agents, the lead and scouts load no Clodex plugins
and deny a few builtin agents, with every skill off and the hand's 35
tools (plan mode among them) off. `clodex` is the aggressive ticket-loop profile
the stock templates used to impose on every team: 35 tools off, every skill off,
no plan mode. Both kits seed a fourth role, `scout`, a one-shot Haiku 5.5 lookup
seat (dispatch spawn, stream io, no CLAUDE.md, tools Bash/Read/Write/Grep/Glob,
every skill off) that a lead files `[agent:task add scout start]` tickets to
before writing a spec; its prompt makes it edit nothing and write one table. A
fifth, `page-scout`, is the same seat with Read and Write only (no Bash, Grep or
Glob, since its input is a saved web page, untrusted content), and its prompt
makes it write one file of verbatim cells with line provenance, coverage and
notices. `[agent:team create <name> root:<abs> kit:<name>]` picks one, `kit:?`
(or an unknown name) lists what is installed, and an unknown name creates
nothing at all. The create IPC takes the same `kit` field.

The copy source is the kit first and the shared library second, so a kit role may
name a library-only stem — the `default` kit's reviewer does exactly that, since
the reviewer's read-only tools are the review's design rather than a restriction
to lift. `team.json` records the kit it was seeded from, and a later role-add
copies from that same kit. A manifest with no `kit` key predates kits and is read
as `clodex`, which is what its roles already name; the key is never written back
onto it.

### Gather — make the team own what it uses

Gather walks the manifest, finds every library piece the team references — role
prompts, project knowledge on the append rail, seat templates, exec defs — and
copies each into the team's own directory under the same stem. Nothing is
rewritten: `team.json` is untouched, the templates keep their refs, and the
team-first rule above means the next spawn simply resolves against the copies.

It never overwrites. A piece the team already owns is reported **kept**, a
plugin-namespaced ref (`<plugin>:<stem>`) is **skipped**, and a ref the library
does not have is reported **missing** (preflight is what tells you about those;
Gather cannot copy what is not there). Running it twice is a no-op reporting
everything kept.

Three ways to run it, all the same plan:

- the Gather button on the roles popover — it shows the plan and asks before
  writing;
- `[agent:team gather]` from the team's lead seat, or `[agent:team gather dry]`
  to see the plan without writing;
- the `team:gather` IPC, for anything driving Clodex.

After Gather, the team's copy is the one to edit. The Templates drawer lists
every gathered template under a **Team &lt;name&gt;** heading, below the library
rows and above the plugin ones; Edit and Delete there write back into
`~/.clodex/teams/<name>/templates/`, and that copy is what the next spawn reads.
The library row it was copied from now says **Shadowed by team &lt;name&gt;** with
a button that opens the team copy — because editing the library row after a
Gather changes a file the team's seats no longer look at.

The same plan is also what the roles popover renders under each role, whether or
not you press Gather: every role row lists the pieces it uses — its system
prompt, its template, the template's own prompt, each append stem, each exec
command — with a badge saying **team** (the team owns it), **library** (borrowed
from the shared library), **plugin** (a namespaced ref, never gathered) or
**missing** (it resolves nowhere). A `↳` marks a piece the role did not name
itself and inherited from its template. Because it is the Gather plan rather
than a second walk, it matches `[agent:team gather dry]` line for line, and
applying Gather flips every **library** badge to **team**.

**The trade-off is upstream fixes.** The three stock role prompts ship as
library files precisely so every team keeps receiving improvements to them; a
gathered copy is a fork and stops. So gather when you want the team to be
self-contained — copied to another machine, or removed without leaving pieces
behind — and delete a copy to fall back to the library version.

## The four things your project must supply

### 1. Where the seats run — handled, but know why

A seat needs a working directory. Ticket seats never had a problem here: the
loop boots them itself and ignores what the template says. A worktree dispatch
boots the seat **inside its own tree** — its shell starts where it works, and it
does not load the shared checkout's gitignored `.claude/CLAUDE.md` (a tracked
root `AGENTS.md` or `CLAUDE.md` does reach it); a role `cwd`
rides along, re-rooted onto the tree. A spawn dispatch has no tree, so its seat
boots at the team's `root` (or the role's area under it). The seat's record
remembers the shared checkout in `worktree.main`, so a seat whose tree is removed
by hand resumes there instead of failing.

The trap is the *other* spawn paths — the lead's
`[agent:spawn name:X template:Z]` with no explicit `cwd:`, which the lead is
told about in its own team roster, and picking a template in the New Session
dialog. Both take the template's `cwd` verbatim. A template that hardcodes an
absolute path therefore boots the seat **in the project that template was
written for**, while its ticket lives in yours. It looks like a working seat.
It is why this is a trap and not a gap.

The fix is a token. A template may write:

```json
{ "cwd": "${TEAM_ROOT}" }
```

and it is expanded, at spawn time, to the root of the team the *spawner*
belongs to. One template serves every team. The shipped `clodex-team-hand`
template — what `Create Team…` gives your hand role — already does this, so a
fresh team needs no action here.

**If the token cannot be resolved, the spawn is refused**, with a message
saying so. It is never quietly replaced with an empty string or your home
directory: substituting the *wrong* root is worse than failing, because the
seat starts, work happens in a tree nobody expected, and the green result looks
like its own. You will see this if you spawn from a template using the token
while sitting outside any team root — the remedy is an explicit `cwd:`.

The same token works in exec command definitions (below), where it has always
worked.

### 2. Exec grants — the shipped ones, and yours

`[agent:exec <name>]` lets a seat run a pre-registered command. Definitions live
in `~/.clodex/teams/<team>/exec/<name>.json` or `~/.clodex/library/exec/<name>.json`
— the team's copy wins — and a template grants a seat a subset by name. The grant
is still the capability: a def under either directory only shapes what an
already-granted name does.

Clodex ships seven definitions and seeds them on first run; the three a team
uses most (the others are `clodex-ctl-read`, `clodex-ctl-seats`,
`clodex-ctl-admin` and `clodex-records`):

| Command | Portable? |
|---|---|
| `clodex-team` | **Yes** — runs a script Clodex itself ships (`${CLODEX_BIN}`). Roster, ticket list, retire. |
| `clodex-monitor` | **Yes** — same. Runs a long command in the background and DMs the seat its output. |
| `clodex-run-tests` | **Yes** — runs `${CLODEX_BIN}/clodex-run-tests.js`, which runs your `scripts/run-tests.js` (the merge gate's runner) and prints a one-line digest. Payload: `tree` picks the worktree to measure; `scope` is `"full"` (default, the merge gate's whole-suite run under the suite lock) or `"own"` (the branch's own tests plus the repo-wide shape checks, no lock unless a selected file binds real ports); `files` (1 to 20 repo-relative test file paths, refused together with `scope`) runs exactly those files and nothing else, routed and locked as an own run, with a digest headed `named: <n> files:` and ledger start and end rows carrying `named: <n>`, the file count, the start row also carrying `files`, the paths in order (first 20, each cut to 300 bytes, `filesCut: true` when cut). A test file is `*.test.js`, `*.test.mjs` or `*.test.cjs` outside fixture, dot and `node_modules` directories. For an own or named run your `scripts/run-tests.js` receives the selected files as positional arguments after `--reporter=dot`; a full run passes none. |

`clodex-run-tests` is the shape to learn from. The one file it needs from you is
`${TEAM_ROOT}/scripts/run-tests.js` — the same runner the merge gate below
already requires, so a project that can merge a ticket can already get a digest.
A def written against a token is portable; the project supplies the one thing
only it can.

The shipped hand template grants all three, because all three work on a fresh
team: a default that fails on first use teaches an operator to distrust the
whole grants list.

**What a stock hand is.** `clodex-team-hand` boots `claude-opus-5-6[1m]` with
**every skill off**, the trimmed tools list, and those three exec grants. It is
lean on purpose: the first team stood up from the bootstrap skill came up with
Fable-class hands carrying every installed skill, and was stopped on cost.
`[agent:team role-set hand model:<alias>]` changes the model (`opus`, `sonnet`,
`haiku`, `fable`). On a Codex template (`clodex-team-hand-codex`,
`clodex-team-lead-codex`) `model:` takes a model id and no aliases. `account:`
is refused on a Codex role for now: the registry holds Claude config dirs.
The reviewer role may name a template of any platform whose adapter declares a
read-only cap — `clodex-team-reviewer-codex` is the shipped Codex option, and it
runs under Codex's OS-enforced read-only sandbox with approvals off;
`clodex-team-reviewer-muse` is the shipped Muse option, and it runs under a
`:read-only`-derived permission profile (`reviewer`, written into the seat's own
settings.json) with approvals off; a platform without a cap is refused before a
seat is minted. `reviewer:<template>` on `task add` or `task start` picks the
reviewer template for that one ticket, from the library templates whose system
prompt is a reviewer prompt. A reviewer gets no library MCP server on any platform; on a
Codex reviewer plugin-bundled servers stay as residue the selection cannot
control. A clodent reviewer runs under `--permission-mode plan` and, because its
adapter's cap declares `denylist`, also keeps the template's Read/Grep/Glob cap as
a tool denylist; it honours the reviewer role's `account:` as `CLODENT_HOME`, and
`CLODENT_HOME` is on the reviewer template env allowlist (`CLAUDE_CONFIG_DIR` is not).

The stock hand and lead templates keep eight tools — Read, Edit, Write, Glob,
Grep, Bash, Agent, SendMessage — and deny the rest of the catalog; the list is
pinned against the catalog, so a tool Claude Code adds is denied on ticket seats
until someone decides otherwise.

The "every skill off" default ships as the sentinel `"disabledSkills": ["*"]`,
which is resolved against this box's skill catalog at spawn. Every surface that
edits a skill list — the template editor, the New Session dialog, a session's
Skills popover, a peer's Edit settings — renders that sentinel as **every row
unticked**, which is what the seat actually runs with, and re-ticking rows there
turns skills back on. A save from a session's Skills popover or a peer's Edit
settings writes the explicit list of names it was showing, so the sentinel does
not survive one: the session then carries that box's names rather than "whatever
this box knows". The template editor and the New Session dialog keep it: a save
there re-emits `"*"` plus a `"!name"` exemption per row left ticked, so the
template stays portable and a skill the box learns of later is still denied.
Re-ticking every row is the exception — that saves `[]`, since the ticks then say
"deny nothing" and a sweep with a total exemption list would still catch whatever
the box learns next. A read-only row (off in a lower layer, or policy-locked)
never becomes an exemption either: it is this box's local state, and on the next
box it would read as "turn this on".

**To add your own:** drop a JSON def in `~/.clodex/teams/<name>/exec/` — or in
`~/.clodex/library/exec/` when you want every team to share it — write the
script it names under your project root, and add the command's name to your
hand template's `execCommands`. Use `${TEAM_ROOT}` rather than an absolute
path, and the def stays portable to your next team:

```json
{
  "argv": ["/bin/sh", "${TEAM_ROOT}/scripts/my-digest.sh"],
  "cwd": "${TEAM_ROOT}",
  "description": "One line the agent reads before deciding to use this.",
  "timeoutMs": 120000,
  "schema": { "type": "object", "additionalProperties": false, "properties": {} }
}
```

**A lead grants its team's own commands.** Without waiting for the operator,
the lead can give a seat on its team a command defined in the team's
`exec/` folder:

- `[agent:team exec-grant <seat> <id>]` — refused unless `<id>` is a team
  definition the lead may itself run (it holds the id, may grant it, or its own
  permissions carry the team's commands), `<seat>` is the lead or on the team's
  roster with a record on this host (another team's seat, `name@peer` and
  unknown names are refused), and the setting below is on. The seat gets one
  `[agent:from team]` line with the payload shape; it may invoke the command at
  once and lists it after its next `[agent:context reload]` or respawn.
- `[agent:team exec-revoke <seat> <id>]` — removes the lead's grant only; an
  operator or template grant of the same id is untouched.
- `[agent:team exec-list]` — the team's definitions, what the lead may
  delegate, and the lead grants of each roster seat that is running, asleep
  or holds one; a grant that no longer passes is named with the reason
  (setting off, definition gone, older seat generation). One closing line
  counts the seats left out.

Every grant, revoke and refusal is written to the host log (tag `team`) with
lead, seat, id and outcome; team edits keep no trail of their own. How the
grant is stored and rechecked at dispatch: docs/exec-tools.md, "Who can grant".

The setting is `leadExecGrants` in team.json (absent = on). Only the operator
sets it, in the desktop app or on a node's web page: the checkbox "Lead may give
this team's own exec commands to its seats" under the team popover's gear
(`team:setLeadExecGrants`, which refuses a connection that cannot type into
seats). No team verb, role-set or template writes it. Off, exec-grant and
exec-revoke refuse, exec-list says so, and every existing lead grant stops passing at dispatch. It is a policy
the host enforces on these verbs and at dispatch, not a barrier against a lead
that can edit files under the team directory with its own shell.

The `description` is not decoration — it is what the seat sees in its prompt,
and it is how the seat decides to reach for your command instead of assembling
the equivalent shell line itself. See `docs/exec-tools.md` for the payload
schema vocabulary.

`timeoutMs` above is a placeholder, not a recommendation. A command that runs a
whole test suite needs far more than two minutes — the shipped
`clodex-run-tests` sits at 111 minutes — and the failure it prevents is not the one it
looks like: the wrapper is killed at the ceiling while the work carries on, so a
run that SUCCEEDED loses its report and keeps holding whatever lock it took.

### 3. The merge gate wants `scripts/run-tests.js`

A merge precheck comes first: `git merge-tree` against the trunk, and a branch that does not merge cleanly is rejected to its hand with the conflicting paths before any suite runs (a CHANGELOG-only conflict passes, since the merge unions it, as does one confined to CHANGELOG.md and the team's union paths); the traffic rows are `verify: merge check against <trunk>` and, on a conflict, `verify: merge conflict — rejected`.
A conflict is sent back by the loop itself at most once per ticket, at either
place it can appear: the verify precheck above, or after an ACCEPT when the
would-be merge of the accepted tip onto the trunk cannot be built (in the
candidate lane's scratch checkout, or by `git merge --no-ff` in the root
checkout). The one return is taken only for a plain content conflict — every
conflicted path has all three stages, one file mode (`100644` or `100755`), no
binary side, no other conflict message naming it, and each stage's blob found
at that same path in its own commit (the single merge base, the target, the
tip), which a rename on either side fails — proven by
`git merge-tree -z` for the ticket's tip against the exact trunk commit the
merge was tried on (`classifyMergeConflict` in git-worktree.js), and never for
a promotion: a promotion's conflict at verify is stopped and cancelled with the
`[promotion <id> STOPPED]` notice as before, and at the merge step it escalates
`merge: merge`. The ticket gets a persisted `conflictReturn` mark (`at`, `where`
as `verify` or `merge`, the full target sha, the full accepted tip — null at
verify — their merge base and the conflicted paths), written in the same save
as the reject; nothing clears it, not the lead's `task reject`, `respec`,
`retry` or `assign`, a new ACCEPT or a restart. A return after an ACCEPT reopens
the ticket as a rework round with cause `merge conflict after accept`,
`sentBackBy: conflict`, no `merge*` state left on the row, and must-fix text
naming the accepted tip, the target sha, the merge base and each conflicted
path (quoted, as data), telling the hand to merge the target commit into the
branch without rebasing or rewriting the accepted commits, to report per
conflicted file what the target changed, what the ticket changed, which
behaviour the resolution keeps and how both were checked, with a focused
assertion for the interaction where one is practical, and to stop and ask the
lead when the two changes want contradicting behaviour. The verify-time return
keeps its own text and cause (`merge conflict`). The next verify of a ticket
sent back from the merge step checks, before any suite or reviewer, that the
recorded target sha and the recorded accepted tip are both ancestors of the new
tip; either missing escalates `verify: conflict-return` with no review. Every
review round of a ticket carrying the mark gets a `MERGE CONFLICT ON RECORD`
block in its scope — the shas, the paths, and two questions the verdict must
answer per conflicted file: "What behaviour from the target could this
resolution undo?" and "What accepted ticket behaviour could it silently
discard?" — and the round opened by the return says the ACCEPT was sent back by
a merge that could not be built. What still comes to the lead, and to the lead
only — the hand is not told in these cases: a second conflict on a ticket that
carries the mark (`merge: merge` after an ACCEPT, with one line saying when and
where the one return was used; at verify a hold at `verify: merge-check` with
recovery class `lead`, whose escalation names the files and whose recovery line
is the one place naming `[agent:task reject <id>] <must-fixes>` as the verb
that sends it back, with no reject, suite or reviewer), a conflict that is not a
plain content conflict (a modify/delete, a rename, an add/add, a binary file, a
mode change, a symlink, a submodule, a directory against a file, or merge-tree
output the reader does not fully understand), each path named with its kind,
and a return that cannot be delivered (no live seat). A `lead` hold is the only
verify hold whose recovery never says to re-close and sends the hand no `HELD`
notice; the hand's own `task done` on it re-runs the check, and when the same
branch tip still conflicts with the same trunk commit (`conflictHeld` on the
row, cleared by the lead's reject) the ticket is held again without a second
escalation. A pair's failure to build sends back and escalates nobody; each
ticket is then built alone and its own conflict, if any, is handled as above.

The team's merge lane (below) decides whether a full suite comes before the
review. Each order is deliberate:

- `post` and `candidate`: before a closed ticket reaches a reviewer, the loop runs
  the branch's test suite, a full run in the ticket's worktree. A cold review is
  expensive, and this never pays one for a branch that fails its own suite. A
  clean ticket costs two full runs, this one and the one for its merge.
- `review-first`: the git checks, the merge precheck and the review diff come
  first as in the other lanes, then the reviewer, with no suite on the branch. A
  clean ticket costs one full run, on the accepted would-be merge. This is for a
  team whose REWORK verdicts mostly follow a green suite, so that the run before
  the review measured a version that was then changed; a REWORK costs no suite
  here. The hand's own-scope run is what stands behind the branch, so the scope
  tells the reviewer that the full suite has not run and quotes the last `own:`
  result line of the report; when there is none, or it is not green, it says that
  instead, and the review goes on.

At `task done` in the `review-first` lane, and on a report ticket in any lane,
the hand's report does not wake the lead: it rides to the lead's next turn, at
the latest 30 minutes after the close (`_deliverRide`), and is on the board at
once. It wakes the lead when the hand closes with `[agent:task done <id> now]`,
and also in the other two lanes, on a staging ticket, on a ticket with no branch
or base on its record, on a re-verify, for a remote seat, on a team with no
`reviewer` role, for a lead that cannot take a ride, and with
`"doneReport": "wake"` in team.json. Any other word after the id is refused, and
the ticket stays open. The ticket's `done` event says which it was in
`delivery` (`ride` or `wake`).
When a report ticket's latest report rode, its ACCEPT wakes the lead and
carries the report in the same turn. A ticket held again on the same merge
conflict, with that ticket's done report still waiting, delivers the lead's
waiting notices at once if the lead is idle.

The reviewer carries its
scope in its system prompt, and the branch's diff (with the round's delta, when
there is one) rides its first turn as an attachment rather than as a path it
has to spend a read on.
The diff is `git diff --text -U20` from the review base to the branch. A file
that is binary by content (a NUL byte in its first 8000 bytes, whatever the
branch's `.gitattributes` say) and at least 256 KiB is left out of the diff text
and listed in the scope under `NOT SHOWN IN THE DIFF`, with its status, path,
size and blob id, and the line is marked `SOURCE EXTENSION, READ IT` when the
path ends in a source or text extension (js, mjs, cjs, ts, json, md, html, css,
sh, py, yml, yaml, txt); a smaller binary stays in the text. A branch whose
only change is such a file still reaches review. The text diff has
no fixed buffer: a diff over 256 MB fails `verify: diff` naming its size and the
largest changed text files. The review base is the recorded base, unless the
branch has merged the trunk in: then it is the merge base with the trunk (when
there is exactly one and the recorded base is its ancestor), so the reviewer
reads the branch's own changes, including any made inside the merge commit, and
the scope's `REVIEW RANGE` names that base. A red verify run is measured a second
time before it rejects — a green re-run proceeds to review and the record names
the first run, while a second red rejects carrying both runs' failing names.
Each suite run leaves a `ticket-loop` row in the IPC traffic: `verify: suite running`, then `suite red (…) — re-measuring` or `suite green (…) — spawning reviewer`, and `post-merge suite running` before the `merged:` row.
A rework is never handed to a ticket seat whose context is already past the
compact threshold of its model row, resolved from the model id in the seat's ctx file (Fable 5.1/5.2 200k, Haiku 5.5 75k, 150k by default): that seat is archived, a fresh one is
spawned onto the same branch and the same worktree, the must-fixes are delivered
there, and the reject reply names both seats.

A finished one-shot hand of a worktree ticket is retired without the lead: at
once when the review says ACCEPT (at its turn end if it is mid-turn), and by the
minute ticket sweep when its prompt cache reads cold while the ticket is in
verify or review. The seat is archived; its worktree and branch stay until the
teardown after the merge, its slot frees, and the ticket's `events` get
`seat-retired` with why. A cold hand is kept while the ticket has a verify hold
other than `verify: box`, and codex seats and seats with no cache reading are
kept until ACCEPT. A standing seat and the lead are never retired this way, and
the sweep leaves alone a retired hand someone resumed. An escalation says when
the ticket's hand is no longer live. A later reject starts a fresh hand on the same branch and tree with the
must-fixes, even when that puts the team one past its hand cap.

A verdict lands as an ACCEPT only when it is a clean one (`scanVerdict` in
tickets-store.js). The VERDICT line's own clause — up to the first `.`, `;` or
`:` that is not followed by a word character, so `a.js:1` does not end it and
neither does a dash — may not carry a condition word (if, once, after,
when, provided, unless, otherwise, pending), and no section whose heading reads
as blocking (MUST-FIX, MUST-FIXES, MUST FIX, BLOCKING, BLOCKERS, REQUIRED, in any
case, with or without `#`, bold or a colon) may hold an item; a placeholder such
as `(none)` is not an item, and the words inside a code fence, a quote or a
sentence are not headings. Anything else does not land: nothing is merged, the
reviewer retires, the ticket stays at review, and the lead gets the full verdict
headed by the line that stopped it and the verbs that get out
(`[agent:task reject <id>] <must-fixes>`, `[agent:task accept <id>]`). An ACCEPT
whose prescribed `MUST-FIX` section lists items still lands and stops the merge
at `must-fix`, as before.

**Today that step looks for `scripts/run-tests.js` in the worktree**, spawns it
with `--reporter=dot`, and reads its summary, not TAP. It also diffs the branch's
`package.json` dependencies against the root checkout's and refuses on drift.

The runner contract `_runTicketSuite` holds a runner to:

- exit 0 means green; any other exit is red.
- stdout carries exactly one summary line, `TOTALS: 12 pass, 0 fail, 12 tests`
  — tests > 0 for a real run; `TOTALS: 0 pass, 0 fail, 0 tests` is an empty
  suite, which verified nothing and escalates. No such line escalates the
  ticket as `verify: suite`, whatever the exit code.
- optional failure lines name the failing tests: `✖ <test name> (<n>ms)`, `not ok <n> - <test name>`, `FAIL <test name>`, `FAILED: <test name>` or `✗ <test name>`.
- optional `SLOW: <n>ms <test name>` lines name tests over the time budget.
- stderr is ignored for the summary.
- the runner takes the suite lock itself; Clodex takes none. It is handed
  `CLODEX_TEST_LOCK_DIR` (the team root's `.test-digest.lock`, also when it
  measures a worktree). On a run with no file arguments, or with
  `CLODEX_TEST_LOCK=1`, create that directory with a plain `mkdir` (it fails
  while another run holds it), write your pid to `pid` inside it so a dead holder
  can be recognised, wait up to `CLODEX_TEST_LOCK_WAIT_MS` if it is held, and
  remove it on exit.

If that file is not there, `_runTicketSuite` reports "could not run" — and
could-not-run is treated as **an escalation, never a rejection**. The hand is
not sent back to redo correct work over a harness it does not control; the lead
is told instead. That degrades *safely*, which is the important half. The other
half: with no runner, **every single ticket escalates to the lead**, so the
loop is usable but not autonomous.

So a project with a different test command has two options today:

- Add a `scripts/run-tests.js` that runs your suite and prints the `TOTALS:`
  line above (`--reporter=dot` is passed to it), or
- Accept per-ticket escalation and have the lead judge each branch.

A project with **no test suite at all** is a first-class case, not a broken
one — it simply takes the second option, and every ticket lands in the lead's
lap for a judgement call. Nothing rejects work for the absence of tests.

> A configurable `verify` field in `team.json` — declare your own command, or
> declare that the team has none — is designed but **not built**. Do not write
> `verify` into a manifest yet; nothing reads it. Until it lands, the runner
> path above is the whole story.

**The suite runs under a lock at the team root, and that is deliberate.** Two
suite runs in one project can rewrite files under each other, so the runner is
expected to lock at the team ROOT even when it is measuring a worktree (the
runner contract above; this repo's `scripts/run-tests.js` does). The consequence is
worth stating plainly, because it looks like a bug the first time it bites: a
hand verifying its own branch holds the lock for the whole run, so an unrelated
ticket's merge can arrive to find the tree busy.

That collision is transient and the loop treats it as such — it waits and
retries every 30 seconds for up to twenty minutes behind one holder, then
escalates with a manual `git merge --no-ff` command and the `task retry`
verb. It does not hold the merge queue while it waits: other tickets merge past
a waiting one. The merges a team has deferred behind its lock are kept on one
list, oldest first deferral first: the first turn that finds the lock free —
a retry's or a newly accepted ticket's — queues every one of them again, in
that order, before it looks for a ticket to test with (**Two tickets in one
run** below), so a timer that fires for a merge already queued again does
nothing and no ticket loses its place to a merge that came back a few seconds
sooner. Only this one refusal retries; a dirty tree, a moved branch and a red
suite still stop on the first try, because each of those is a state a human
has to look at.
The merge lands the commit the reviewer read, not the branch ref: the verify step stamps the diffed head on its round (`rounds[].headSha`), and the gate refuses when that round carries no `headSha` (`merge: moved`) or when the branch tip is no longer that sha (`merge: tip-not-reviewed`; `merge: moved` when it moves while the `candidate` lane tests the merge), so a commit pushed after the review never reaches the trunk unreviewed. When the gate passes, `git merge --no-ff` is given the sha itself.
The row of a ticket is data, so the loop checks it before it acts on it, each time. Before it links, submits or runs anything in the ticket's folder, before it picks a staging ticket's tests there, and at every merge turn, the folder must be a worktree in `git worktree list` of the team root, not the primary checkout, with the row's branch checked out, and no other unfinished ticket may name the folder or the branch: `folder-not-recorded`, `folder-unread`, `folder-not-listed`, `folder-is-primary`, `folder-bare`, `folder-prunable`, `branch-mismatch`, `folder-shared`, `branch-shared`. At verify, when it records an unreviewed ACCEPT and at the merge, a staging ticket's branch must be the one `team.json` names now and not the trunk, set or derived: `staging-mismatch`. The commit the review diff ends at is the one git gave when the diff was made; a row that records another one for the round gets no reviewer (`head-moved`), and a branch tip or a recorded head that is not the commit the ACCEPT was given for is not merged (`tip-not-reviewed`). That commit is kept in memory: after an app restart only the recorded head is left to compare the tip with. On a refusal nothing runs and nothing merges, and the lead gets the usual escalation, `verify: <key>`, `review: head-moved` or `merge: <key>`; every one but `tip-not-reviewed` can be run again with `task retry` once the cause is gone. Two tickets that one standing seat worked on in the same folder stop each other when the first was not merged before the seat moved on: the first at `branch-mismatch`, the second at `folder-shared`. Merge the first by hand and `task accept` it, then `task retry` the second.
The verdict itself is bound the same way, one step earlier: the reviewer's seat record carries the review round, the rework round and the commit it was spawned on (`reviewRound`, `reviewReworkRound`, `reviewHead`: the commit the review diff ends at, or else the branch tip). A verdict counts only while the ticket is still in that round and the branch tip is still that commit; otherwise it is discarded unsaved, the reviewer is retired, and the lead gets one `[ticket <id> <verdict> DISCARDED]` notice naming the commit read and the commit there now. The ticket goes on in the state it is in: one back with its hand after a reject stays with its hand, and one still in review re-runs from verify so the tip gets its own reviewer (or the notice names the reviewer already on it). This closes the window where a reject arrives while the reviewer is still starting and so misses the retire pass: its later ACCEPT of the old commit used to land on the ticket after the hand's next commit. A reviewer record with no binding (spawned before this landed) lands as before.
An auto-merge carries a `mergeWaiting` stamp from the ACCEPT until it finishes: `queued` while it waits its turn on the merge chain, `testing-candidate` while the `candidate` lane tests its would-be merge, `suite-in-flight` while it is deferred behind a lock (its `task retry`, after an escalation, queues it again with the hour's count at zero), `trunk-held` (with `mergeWaitingHold`: `ref`, `ticket`, `team`, `since`) while another merge holds the branch, and `merging` (with `mergeWaitingSha`) once the merge commit is on the trunk and its post-merge suite runs. A post-merge suite that fell back from a runner also carries `mergeWaitingHome` (`since`, `limitMin`), dropped before a second run and when the merge ends.
At boot a `queued`, `suite-in-flight` or `trunk-held` row whose branch is not yet on the target is requeued with a fresh twenty-minute cap. In the `post` lane a `suite-in-flight` or `trunk-held` row already on the target was landed by hand and only loses its stamp, unless the merge hold names that ticket; the `candidate` lane has its own table under **Merge lane** below.
In the `post` lane a `merging` row, or one already on the target that is `queued` or named by the merge hold, means a merge reached the trunk without a finished suite: boot never requeues or forgets it. When the merge hold names that ticket the row gets `mergeError: unverified` and the lead `merge: unverified`; with no hold naming it (a row from an older version, or a stop after the hold ended) it is stamped `mergeError: unexpected` and escalated with the `git revert -m 1` command for its sha.
A merge onto a branch is held from just before `git merge` until its result is known, by one record per repository and target branch at `<git common dir>/clodex/merge-holds/<ref, percent-encoded>.json`; every team and every Clodex on that repository meets at that file, and any record there makes every other merge onto the branch wait. A green run on the merge commit ends the hold, and so does a clean revert.
The loop reverts a merge only when the post-merge suite ran to its end, printed its `TOTALS` line with at least one failing test, and HEAD of the merge checkout was that merge, on the target branch with a clean tree, before the run, after it and right before the revert. A red from the runner, or from this host when the team has no runner (`gate:on`) or the lead asked for `verify <id> home`, is not measured a second time. A red from this host after the runner did not decide is measured once more, runner first, before anything is reverted: the merge is reverted only when the second run is red too and at least one failing test name is the same in both; a test that only ran over the time bar, a stale slow-test entry and a parent test whose only failure is a subtest do not count. A second run that passes verifies the merge: the hold ends, the ticket is closed out as on any green, and the notice names the tests that failed in the first run as a likely flake. A second run that fails with other names (cause `red-then-other`) or does not decide, a refusal to run here included (`red-then-undecided`), keeps the merge unverified, and the notice names both results. Before any revert the failing names (the ones common to both runs where there were two) are compared with the last finished suite result the loop has for the same branch at the commit the merge was made onto. When it has none, it first runs the suite once on that commit, runner first and under the same stops as the run after the merge, in a scratch checkout that it makes and removes itself, placed like a ticket's worktree (`<root>-pre-merge-<merge sha>` beside the repository's real directory, or `<root>/.clodex-wt/pre-merge-<merge sha>` for `worktrees: in-root`; when that folder is not writable, `~/.clodex/scratch/<repo>-<hash>/`, and the notice then names it), and keeps the result for that commit. The branch stays held for that run, so no other merge starts. When that run cannot start, is cut short, prints no `TOTALS` line or may not have named every failing test, the merge stays, unverified, with the cause `pre-merge-unmeasured` (`pre-merge tree not measured` in the escalation). One such run that ended is all a hold gets; a later `verify` or boot run repeats it only when none ended. A commit that lands on the branch meanwhile stops the revert. When every one of them already failed there, the merge stays, unverified, with the cause `trunk-red`: the escalation says `trunk already red`, names the tests, and says the branch was red before this merge. One new name, or a list that may be incomplete (200 names or more, more failures counted than named, two failures with one title, an error outside any test, output cut at 64 KB) means the revert goes ahead; the notice gives the result of the run on the earlier commit when one was made. The results come from these runs, post-merge runs and `verify` runs only, not from a ticket's branch verify, whose failures may be the branch's own: each is kept as `result` (`sha`, `at`, `failing`, at most 200 names) on the line `history.jsonl` gets when a hold ends, or on a line of its own (`how: pre-merge`) for a run on the earlier commit; a revert carries the result of the commit it goes back to over to the revert commit, whose files are the same. A run killed at its limit, one with no `TOTALS` line or zero tests, a non-zero exit with no failing test, a run the runner did not decide and this host may not take over (see `fallback:hold` below), a HEAD that moved during the run (a green result is discarded too), a checkout left dirty, a revert that failed, and a revert refused because another suite holds the lock all keep the merge: the ticket is stamped `mergeError: unverified` with a `mergeHold` (`ref`, `sha`, `cause`, `since`), the hold stays, and the lead gets `merge: unverified` with the cause, the route, the elapsed time, the limits and both shas.
A merge that meets a hold waits: the row is stamped `trunk-held`, its lead gets one `MERGE WAITING` notice per hold (which ticket holds the branch, since when, what ends it), and the merge starts by itself when the hold ends, checking the hold again as it starts. There is no limit on the wait. A hold ended in this app starts the waiting merges at once; one ended elsewhere, or by hand, is seen within thirty seconds. Merges onto another branch or another repository do not wait. A hold that turns from a running merge into an unverified one is told once more. A revert by hand does not end a hold; the two verbs below do. `merge: hold-unreadable` (git could not name the repository) and `merge: hold-unwritable` merged nothing.
A hold left by an app that stopped is never dropped: boot, or the next merge that meets it, marks it unverified and tells the ticket it names once, also when the merge had not landed yet. An owner is judged by its process id only on the same host, which is the hostname plus the random id in `~/.clodex/host-id`; a record from another host, or from a version without that id, is left alone until its deadline. A record that cannot be read is a hold. At the next start the loop runs the suite again by itself, once, on a hold whose cause is `restart` or `crash`, for a team this app runs: it goes through `verify` below with trigger `boot`, after a wait of up to five minutes for the lead and up to five more for a `gate:on` runner to come back, merges nothing, and any red on this host is measured twice before a revert, also for a team with no runner. A crash hold gets one such run for its life (`auto.crash` in the record), so a run that is cut short again is told and waits for the lead. The lead who asked for a re-verify that was cut short is told before that hold is verified again. If that seat is not back within five minutes, the lead of the ticket the hold names is told in its place. Holds on other branches do not wait for it. A run that could not start is told once with its reason and tried again at the next start.
`[agent:task verify <id>]` (lead only) on a ticket the hold names, or one waiting behind it, runs the full suite on the target branch as it stands, in the merge checkout, and merges nothing; `[agent:task verify <id> home] <reason>` runs it on this host although the team has a runner, and keeps the reason in the record and on the ticket. The checkout must be on the target branch, at its tip and clean, or nothing starts. A green run ends the hold only when the tip it ran on is still the tip. A red run reverts the merge only when the tip is that one merge, after the second run described above where one is due; any other result keeps the hold and tells the lead who asked and the lead of the ticket it names. A run cut short by an app stop is told to both at the next start. A hold owned by another host is never ended by `verify`.
`[agent:task unhold <id>] <reason>` (same tickets, lead only, reason required, 500 characters at most) ends the hold without a run and records who, when, the tip and the reason in `history.jsonl` beside the records and as a `merge-hold-release` ticket event. It is refused while a verify of that hold runs, and on a hold owned by another host until its deadline. A record that cannot be read names no ticket, so the lead of any ticket bound for that branch may end it, and only this way.
When either verb ends a hold, each ticket it names is settled: a merge still standing closes the ticket out with a MERGED notice that says how it was verified, or `NOT verified` with the reason; a merge undone by hand is stamped `mergeError: reverted`, nothing is torn down and the lead is told what to do; a ticket sent back meanwhile is left alone. The waiting merges then start. `task accept` is refused while the hold names the ticket, and `task retry` and `task done` on such a ticket name these verbs.
The boards show all of this. `task list` and `clodex-team tickets` put a mark after the state of the row: `merge verifying` while a suite runs on the landed merge, `merge unverified: <cause>` (`run cut short`, `no result`, `trunk already red`, `pre-merge tree not measured`, `a restart was waiting`, `the app stopped before a result`, `another host gave no result` and so on) when it waits for the lead, `merge waiting on <id>` for a merge parked behind a held branch. `merge unverified` replaces `!! MERGE FAILED: unverified`, because that merge landed. The marks come from the hold record, and from the row's own stamp when no record names the ticket. Below the open board there is one line per held branch of the repository, whichever team holds it: the branch, the ticket, the state, since when, and who can end the hold: the two verbs with the id of the held ticket when it is on this board, else with the id of a ticket here that waits for that branch, else the lead of the team that holds it. The tickets viewer shows the same marks on an opened ticket, not those lines; on its rows the step below replaces the mark. A merge that passed on a second run after a first red gets no mark on the open board; `task list done` and the viewer's closed list show `flaky first run: <names>`, three at most, from the ticket's `flakyFirstRun`.

What the loop is doing with a ticket is also one line on the row of its seat in the sidebar and on the rows of the tickets viewer: `working`, `checking: suite running (4m)`, `checking: waiting for the suite, 2 runs ahead (11m)`, `in review, round 2 (3m)`, `in review, round 2, suite after ACCEPT (3m)`, `rework, round 2`, `accepted: merge queued`, `accepted: testing its merge (4m)`, `accepted: merging`, `accepted: waiting on t123's unverified merge (48m)`, `accepted: waiting on t123's merge, which is being verified (3m)`, `merged: verifying on master (6m)`, `merge not verified: <cause>`, `stopped: needs the lead (<step>)`. A seat that waits on the loop has its own colour, and a stopped one an orange edge. A ticket whose spec or rework never started a turn on its seat is stopped too, until it is assigned again, sent back or closed.
A release stops in its preflight while the branch it ships is held: `scripts/release.sh` runs `scripts/merge-hold-check.js [--ref <branch>] [--json]`, which reads the record and writes nothing. It exits 0 with `clear`, 1 with the hold (state, cause, ticket, merge, since when, the owner when it is another host, and the two verbs above; a record that cannot be read is a hold too), or 2 when there is no answer, such as outside a git repository or for a branch that does not exist. Any exit but 0 stops the release and no setting goes past it: a hold is ended first, with one of the two verbs. The check runs again after the smoke tests, before the version bump. A release resumed at its own tagged commit is not checked again.
The wait and its escalation name the tree whose suite holds the lock, read from the `tree` file the runner writes beside `pid`.
A change of holder pid between samples resets the twenty-minute budget, since a succession of suites is not one stall; a one-hour cap still escalates and says how many distinct holders it saw. Both budgets count only the time a merge spent deferred behind a holder, from each deferral to the moment it was queued again: time queued behind another merge, or being tested, does not count, so a merge first deferred an hour ago that spent most of it in the queue is deferred again, not escalated. The escalation ends with `[agent:task retry <id>]`, which queues the merge again and starts both budgets over.

Suites that wait for this lock are served in the order they started waiting, a merge's own run first (docs/tests.md). A ticket's suite waits at most 90 minutes in all (`TICKET_SUITE_LOCK_WAIT_MS`) and at most 22 behind one run that does not finish, and is killed 21 minutes after the 90 (`TICKET_SUITE_TIMEOUT_MS`, 111 minutes from its start, waiting included). The refusal says which of the two limits it met.
An `[agent:reboot]` holds while a merge or its post-merge suite is in flight, like an exec run, and the held line names the ticket.

The rule that follows, for anyone reading a refusal: **a lock collision is not a
wedge, and a lock is never cleared by hand.** A refusal names the pid holding
the lock, but a pid file lags its real holder — the printed pid can be dead
while a different live run holds the lock. Check `ps` for a live runner before
concluding anything. Deleting a valid lock deadlocks the two runs it was
protecting.

**Merge target.** The loop merges an accepted ticket into the team's trunk, not
a hard-coded `master`. With no `trunk` key in `team.json` the trunk is the repo's
default branch: `origin/HEAD` if the root has one, else a local `main`, else a
local `master`, else whatever the root has checked out. Set it per team with
`[agent:team trunk <branch>]` (lead only; the branch must exist in the root
repo) or the "merge target" field on the lead row of the roles editor; bare
`[agent:team trunk]` shows the effective value and whether it is set or derived.
The merge gate refuses (`merge: on-master`, kept as the key for stability) when
the root checkout is on anything other than that branch, and names it.
`[agent:team trunk @head]` makes the trunk per ticket instead: task start
records the branch the root is on as `worktree.baseBranch` (refusing a detached
root), and that ticket merges back into that branch, so the gate refuses when
the root has since moved to another branch.

**Merge lane.** `mergeLane` in `team.json` selects the order of an accepted
ticket's merge and its suite: `post` (merge, then run the suite on the trunk; the
default when the key is absent), `candidate` (test the would-be merge commit,
then fast-forward the trunk to it) or `review-first` (as `candidate`, and no suite
runs before the review). Set it with `[agent:team merge-lane post|candidate|review-first]` (lead only, own team; a
change applies to merges that start after it, and to the suite before the review of
tickets closed after it); bare `[agent:team merge-lane]`
shows the effective value and whether it is set or the default. Any other value
is refused by the verb, and one written into the file by hand is dropped with a
warning (`{ field: 'mergeLane', status: 'invalid' }` on the loaded team) and
reads as `post`.

In the `candidate` and `review-first` lanes a merge passes the same gates as in `post`, then the
loop merges the reviewed commit onto the trunk's current tip in a scratch
checkout (`<root>-merge-candidate-<id>`, removed whatever happens) and runs the
full suite there. The checkout is placed like a ticket's worktree: beside the
repository's real directory (a team root reached through a link is followed), or
`<root>/.clodex-wt/` for `worktrees: in-root`. When that folder is not writable it
goes to `~/.clodex/scratch/<repo>-<hash>/`, and the escalation and MERGED notices
then name it. The row waits as `testing-candidate`. The outcomes:

- **Green** (a `TOTALS` line with tests and none failing, and exit 0): the tested
  merge and its result are recorded on the ticket (`mergeCandidate`), the trunk is
  fast-forwarded to exactly that commit, and the ticket closes out. The MERGED
  notice says `tested before the merge at <sha>`. No merge hold is made and no
  suite runs after the merge.
- **Red**: the suite runs once more on the same commit. A pass there counts as
  green, with a likely-flake note. A second red that shares a failing test sends
  the ticket back to its hand as a rework round, "sent back by the suite", with
  the file of the failing output. The trunk did not move, so nothing is reverted.
- **Undecided** (two reds with no test in common, no `TOTALS` line, zero tests, a
  timeout, a slow gate that trips twice): nothing is merged and the lead gets
  `merge: candidate-undecided` with the evidence. `task retry` runs it again. The
  exception is a ticket with no branch suite behind it (`review-first`) whose slow
  gate trips twice on a test in a file its branch changed: it goes back to its hand
  with the `SLOW GATE` text, "sent back by the suite"; a promotion is stopped
  (cancelled) instead, not sent back.
- **The trunk moved** during the run, or a suite now runs in the root checkout:
  the tested merge is discarded, built again on the new tip and tested from zero,
  at most three times; then the lead gets `merge: trunk-moved` or
  `merge: root-suite`, naming that limit, the last base and the tip. The ACCEPT
  stands, and `task retry` enters the lane again with the count at zero.
  The count is kept on the ticket (`mergeCandidate.rebuilds`)
  across a restart and a wait; a wait behind a merge hold does not add to it.
- **The trunk was already red**: when every test that fails in both runs is on
  record as failing on the commit the merge was built on, the ticket is not sent
  back; the lead gets `merge: trunk-red` and can `task retry` once it is fixed.
  With no result on record for that commit, the loop first runs the suite once on
  it, in the same scratch checkout, and records what it found; unless that run never
  started (a failed spawn, a refused suite lock), it is
  not repeated for that commit, whatever it gave. This needs the complete list of failing
  names from both runs: when either list may be cut short, the ticket goes back to
  its hand.
- **The root checkout is dirty or on another branch** at the publish: nothing is
  merged and the lead gets `merge: dirty` or `merge: not-on-trunk`.

In the `review-first` lane the candidate run is also the ticket's first full suite,
so a red there usually means the branch itself. The ACCEPT is void, the rework goes
to the ticket's hand (a fresh seat when the first one was retired), and the next
close is reviewed as the next round, whose scope says the suite sent the earlier
ACCEPT back. Nothing that belongs to a branch suite is entered: no `verify: box`
hold, no home bypass and no wait for the suite; `task verify <id>` answers that the
ticket has no branch suite and names what it waits for. The git checks before the
diff keep the `verify` step and its holds (`verify: commits-on-branch` and the like)
for the seconds they take. A staging ticket keeps its own order, a `report` ticket
has no suite in any lane, and a promotion follows the lane. The lane is read when
the ticket closes and again when its merge starts: a ticket reviewed with no suite
whose team has gone back to `post` gets its full run on the trunk after the merge.

**Two tickets in one run.** `[agent:team merge-batch 2|off]` (lead only, own team; bare
`[agent:team merge-batch]` shows it) sets `mergeBatch` in `team.json`. It is off by
default, is refused in the `post` lane and does nothing there. With it on, an accepted
ticket that takes its merge turn looks for the first other ticket that waits for the
same trunk and passes the merge gates; staging tickets and promotions are left out.
The merges deferred behind the team's suite lock are queued again, oldest first, by
the turn that finds the lock free, before that search, so a mate is found among them:
with four tickets on lock timers and a fifth accepted while the lock is free, the runs
are the new one with the oldest, the next two together, and the last alone.
The loop builds both merges in one scratch checkout
(`<root>-merge-candidate-<id>-<second id>`), one merge commit per ticket in queue order,
and runs the full suite once, on the last commit. The second ticket's row says
`accepted: tested together with <first>`.

- **Green**, the trunk still at its base, both branches at their reviewed commits and
  both tickets still accepted: the result is recorded on both tickets, the trunk is
  fast-forwarded once and both close out, first ticket first. Each MERGED notice names
  its own merge commit and says `tested before the merge, together with <other>, at
  <last commit>`.
- **Anything else** (red, slow gate, no `TOTALS`, zero tests, a timeout, a trunk or branch
  that moved, a reject, respec or cancel of either) gives no result to either ticket:
  the run is discarded, nobody is sent back, the suite is not run again on the pair or
  on the trunk, and each ticket that is still accepted merges on its own as above, in
  its old order; a first ticket that had left the queue to wait for its runner goes behind
  the merges queued since. A reject, respec or cancel of either ticket stops the run at once.
  The output of a run that was not green is kept, and the log names the file.
- **A merge that conflicts** ends the pair before any suite; the first ticket goes on
  alone at once and the second keeps its turn. Neither is sent back or escalated by
  the pair's failure; a conflict a ticket then has alone against the trunk gets the
  one automatic return described above, or escalates.

A ticket is tested together with another at most once (`mergeBatched` on the ticket);
after that it merges alone.

What the lead does while the candidate is tested:

- `task reject`, `task respec` and `task cancel` stop the run, on this machine or
  on a runner, remove the scratch checkout and its owner file, and merge nothing;
  nothing is escalated. A respec here also reopens the ticket as a rework round on
  the same branch, with the new spec as the rework text. In the moment the tested
  merge is being published, and after a restart until that merge is settled, all
  three are refused. A cancelled ticket's hand is sent
  nothing: it closed that ticket when it reported it done.
- `task accept` is refused, saying that the merge is being tested.

One merge runs at a time. An accepted ticket behind another waits as `queued`, with
the ticket ahead of it in `mergeWaitingHold` (`ticket`, `team`), and its row says
`accepted: waiting on <ticket>'s merge`. That holds however it came back to the
queue: after a suite lock, after a hold or after a restart. When
the one ahead is rejected, cancelled or accepted by its lead, the tickets
behind it name the merge before it. A ticket that waited
behind a hold keeps that hold in `mergeWaitingHold.parked`, so the lead is not told
again if the same hold still stands.

A restart in the middle of a merge is settled at the next start from
`mergeCandidate` and git alone, with no hold, no revert and never a second merge
of the same work:

| found at the start | what the loop does |
|---|---|
| the tested merge is on the trunk, the ticket is not closed out | finishes the close-out; the MERGED notice says it was completed after a restart |
| the tested merge was published and later reverted on the trunk | announces nothing and removes nothing; the lead gets `merge: reverted` with the reverting commit |
| tested green, not published, the trunk still at its base | publishes it and closes out |
| tested green, the trunk moved | discards it, builds and tests again; counts as one of the three rebuilds |
| the suite was running | builds and tests again; the ACCEPT stands and the rebuilds made so far still count |
| the suite was running, and another live Clodex owns the checkout | leaves the row and the checkout alone, tells the lead once (pid, checkout, owner file, deadline), looks again every thirty seconds, and builds and tests again once that owner is gone |
| two tickets were tested together and that merge is on the trunk | closes out each one that is not closed out yet, from the records |
| two tickets were tested together and that merge is not on the trunk, or their suite was running | never publishes it: clears the record and tests and merges each on its own |
| waiting (`queued`, `testing-candidate`, `suite-in-flight` or `trunk-held`) with no tested merge, the branch already on the trunk | merges nothing; the lead gets `merge: merge` saying `already-merged` |
| the ticket was rejected or cancelled | discards it, nothing merged |
| the branch moved after the review | discards it, nothing merged; the lead gets `merge: moved` |
| the record does not match the repository, or lacks a field | merges nothing; the lead gets `merge: candidate-record` with the record's fields |

Candidate checkouts left by a run that stopped are removed at the same start,
uncommitted changes included: only detached worktrees registered in this repository,
named `merge-candidate-t<n>` (or `merge-candidate-t<n>-t<m>`) as the loop names them,
and whose owner record
(`clodex/merge-candidates/` in the repository's git directory) names a Clodex that is
no longer running. A checkout with no owner record is never removed, whatever its
name; when it stands where the loop would build, the lead gets `merge: candidate`.

A standing merge hold is still waited for, before each build and before the
publish. A staging ticket's merge keeps its own order: it runs no suite in either
lane.

A run of a merge carries `CLODEX_MERGE_SHA` (the merge commit) and
`CLODEX_MERGE_BASE` (its first parent) in both lanes, on this machine and on a
suite runner: the candidate suite, the post-merge suite and a re-verify. Every
other run has neither. A runner takes these two `CLODEX_` names and no other, only
on a merge job and only as full 40-character commit ids; a runner too old to say it
takes them (`jobEnv` in its info) is sent the job without them.

**Staging branch.** A team can name an integration branch beside its trunk
with `[agent:team staging <branch>]` (lead only; stored as `staging` in
`team.json`). The branch must exist in the root repo and can never be the
team's effective trunk; it is refused while the trunk is `@head`, and
`[agent:team trunk <branch>]` refuses the staging branch in turn, and
`[agent:team trunk @head]` is refused while a staging branch is set. Set the
trunk explicitly beside a staging branch: a derived trunk can fall back to
whatever the root has checked out, and when that is the staging branch no
staging ticket merges (`staging-mismatch`). Bare
`[agent:team staging]` shows it; `[agent:team staging off]` clears it, refused
while an open ticket is stamped for it. `[agent:task add <role> staging]` (a
position-free modifier like `park`; refused with no staging branch set or on a
`done: report` team) stamps the ticket with the branch name at filing: its
worktree is cut from the staging tip and it merges back there. A later
change of the team setting does not move it: while the team names another
branch, or none, the ticket merges nowhere (`staging-mismatch`), until the lead
sets the branch back and runs `[agent:task retry <id>]`. Such a ticket merges in the root
when the root has the staging branch checked out, and otherwise in a worktree of
that branch the loop creates at the first staging merge and reuses after (named
`staging-<branch>`, beside the ticket worktrees), so the root stays on the trunk
and trunk tickets keep merging there. That checkout sits beside the resolved
team root, so a root that is a symlink gets it beside the real repository; a
worktree of the staging branch already at the path beside the symlink is used
instead. The loop links each path the team declares under
`linkPaths` or `testRunner.setup.paths` from the team root into that checkout and into a
promotion tree, where the tree has nothing at it yet, so a project whose
packages live in a subdirectory resolves them there. The loop installs
nothing: the root's copy must be installed, or the link is skipped with a
warning. The merge and its clean-tree and branch
checks run in that checkout; a checkout that cannot be prepared, such as a
branch checked out elsewhere, escalates at `on-staging` with git's refusal, as
does a staging checkout on the wrong branch. Bare
`[agent:team staging]` names that checkout; `off` or a change of branch removes
it when clean and at the branch tip, and otherwise keeps it and names its
path. `task list` marks the row `[staging]`. A staging ticket's verify suite
runs only the branch's own tests: the selection of a hand's `own` run, from
the team's test roots, measured against the staging branch, passed to
`scripts/run-tests.js` as positional arguments and always run on the home
machine (no box job and no shadow submit, whatever `gate` is; a host hold
still defers it, and a runner requiring an architecture home lacks still
holds it). A selection of no tests runs nothing; a staging branch that does
not resolve or shares no merge base fails `verify: suite`, and a red run
rejects to the hand saying the branch's own tests fail. Each round stamps
`ownVerify` (`base`, `files`, `counts`, `ran`, `at`) on the ticket. A green
(or empty) own-scope verify merges at once: no reviewer is spawned, the
ticket and its round are stamped an `unreviewed` ACCEPT whose round `headSha`
is the tip the verify read (a commit landing after it is refused at
`tip-not-reviewed`),
and no suite runs on the staging branch after the merge, so there is no
revert either. `task list` marks such a row `[unreviewed]`, and the lead's
`[agent:task reject]` reopens it as it does any ACCEPT. The full suite and
the cold review happen on the staging branch as a whole: the branch-level
check and the promotion into the trunk, which takes the normal reviewed path,
are what test and review staging work. Its merge commit says
`Unreviewed staging merge: own-scope tests only.` in place of the review
rounds and verdict, and the team status's last reviewer verdict skips it. A
team must not publish from the staging branch.

`[agent:team staging check]` (lead only) runs the full suite on the staging
tip in the checkout staging merges use, on the process-wide merge chain, so
no merge and no other check runs beside it; a second request while one is
waiting or running is answered with that and not queued. A missing staging
branch, a checkout git will not make and a dirty or wrong-branch checkout are
refused at once; otherwise the reply is `staging check of <branch> at <sha12>
queued`. The tip is read when the check starts, so a merge queued ahead of it
is measured. The run is a post-merge run (suite lock at the team root, the
team's box when `gate` is on, run at home under `fallback:hold` or an
architecture home lacks) with the ledger kind `staging-check` when it runs at home (`post-merge` on a runner). Nothing on the
branch is changed or reverted, green or red. The lead gets one `ticket-loop`
message, `[staging check] <branch> at <sha12>: <outcome> — <summary>`, plus
the failing tests and the path of the preserved output (under the project's
`tasks/staging-<branch>/`) when it is not green. A pending restart holds while
a check runs, and a check that comes up while a restart is waiting is not run.
A check, like a `task verify` of a landed merge, is written to `chain-asks.json`
beside `team.json` while it waits its turn (a check until it ends): when the app
stops first, the lead who asked (the team's lead when that seat is gone) is told at
boot that it was dropped and how to ask again.
The last result, `{ branch, sha, outcome, summary, at }` with outcome `green`,
`red` or `could-not-run`, is kept in `staging-check.json` beside the team's
`team.json`. Bare `[agent:team staging]` adds how many commits the branch is
ahead of the trunk, how many of those are merges of unreviewed tickets (a done
`unreviewed` ticket stamped for the branch whose round `headSha` is the second
parent of a merge commit in `<trunk>..<staging>`), and the last check: its
outcome, sha, how many commits behind the tip it is (or that it is on a commit
no longer in the branch) and its age, or `never run`.

`[agent:team staging promote]` (lead only) takes staging work into the trunk.
It freezes the staging tip `T` on a branch `promote-<T12>` (reused when it
already points at `T`, refused when it points elsewhere) with a worktree made
and dependency-linked like a ticket's, and files one ticket assigned to the
lead, titled `Promote <staging> into <trunk>: <n> commits, <k> unreviewed
merges (<ids>)`, stamped `promotion: { staging, tip, base }` where `base` is
the single merge base of the trunk and `T` (after a green promotion, the
previous `T`). It carries no `staging` stamp, so it enters verify as if
closed by hand and takes the normal path: the full suite in its worktree, a
cold review of `base..HEAD` (review first under `merge-lane review-first`), and the merge into the trunk with the post-merge
suite and revert-on-red; on a green merge its worktree and branch are removed
and the staging branch is left as it is. Staging keeps taking tickets
meanwhile; what lands after `T` waits for the next promotion. Refused with no
staging branch, when staging is not ahead of the trunk, while a promotion is
open, when the last staging check is red at `T`, and while a staging merge or
check of the team is on the merge chain. A promotion has no hand, so wherever
the loop would send a ticket back (a red suite, the slow gate, a merge
conflict, a REWORK verdict) it stops instead: the ticket is cancelled, the
lead gets one `[promotion <id> STOPPED]` message with the evidence and
`Nothing reached <trunk>`, and the worktree and branch are removed; the fixes
go to the staging branch as staging tickets before the next promote. Holds
(a suite that could not run, infra, a dirty root at merge) stay holds with
their usual recovery. `task list` marks the row `[promotion]`; `task reject`
and `task respec` are refused on it, `task cancel` ends it and removes its
worktree and branch, and `[agent:team staging off]` or a change of branch is
refused while it is open. No cost is booked for its seat, since it has none.

**Test roots.** A hand's `clodex-run-tests` `own` run picks the tests for the
code its branch changed ("by subject") from the test files under the team's
test roots: `test` and `cli/test` unless `team.json` says otherwise with
`"testRoots": ["test", "web/workshop/test"]` — 1 to 8 repo-relative
directories, each at most 200 characters, with no `..`, empty or dot segment,
no whitespace and no leading `/` or `-` (a trailing slash is dropped). An
invalid value is dropped with a warning (`{ field: 'testRoots', status:
'invalid' }` in `droppedFields`) and the default applies. Set it with
`[agent:team test-roots <dir> [<dir> …]]` (lead only; each directory must exist
in the root), clear it with `[agent:team test-roots off]`; bare
`[agent:team test-roots]` shows the effective roots and whether they are set or
the default. The host hands the roots to the wrapper (`CLODEX_SUITE_TEST_ROOTS`
in the exec child's env), never the hand's payload, whose schema refuses a
`testRoots` key. A root missing from the measured tree is skipped. A test
reaches its subject through any quoted relative path (`require`, `import … from`,
`import()`), so ES module tests (`*.test.mjs`) are found too. Your
`scripts/run-tests.js` receives the selected files as positional arguments
after `--reporter=dot`. The roots change only what `own` selects: a full run,
a `files` run and the runner are unaffected.

**One conflict the loop resolves itself: CHANGELOG.md.** Every ticket adds its
bullet at the end of `## Unreleased`, so the second of two in-flight tickets
always conflicts there even when nothing else overlaps. When the ONLY conflicted
path is the root `CHANGELOG.md` and both sides did nothing but insert lines
(nothing deleted or rewritten, no `## ` heading added on either side), the loop
keeps both — the trunk's bullet above the branch's — completes the merge commit and
says so in the `[ticket MERGED]` notice, so you read `## Unreleased` once before
a release. Any other conflict except the release-stamp case below, in that file or any other, still escalates on the
first try.

**Union paths: other append-only files the loop resolves.** The lead can name
more files that every ticket appends to (a registry list, a log):
`"unionPaths": ["data/list.json", "docs/log.md"]` in team.json — 1 to 32
repo-relative files, the same grammar and refusals as `testRoots` plus no glob
character; an invalid value is dropped with a warning (`{ field: 'unionPaths',
status: 'invalid' }` on the loaded team). Set it with
`[agent:team union-paths <file> [<file> …]]` (lead only; each must be a file in
the root), clear it with `[agent:team union-paths off]`, and bare
`[agent:team union-paths]` shows the list. Only the lead's verb writes it.

When every conflicted path at the merge is CHANGELOG.md or on that list, the
merge precheck passes it and the merge step resolves each file and concludes
the merge commit; one conflicted path outside that set and the merge escalates
exactly as with no list, nothing resolved and the checkout restored. A team
with no list behaves exactly as before. CHANGELOG.md keeps its own rules above.
A listed file is resolved by its type:

- `.json`, first by splice, node by node: a node only one side changed (by
  parsed value) takes that side's text, so the trunk's text stays and a
  branch-only change replaces exactly that node's trunk bytes with the
  branch's. Where both sides changed one array as pure appends, or one object
  by added keys, the output keeps the trunk's text with the branch's new
  items (or keys) inserted after the trunk's last item of that array (or
  object), each as the exact text it has in the branch file. An item or key
  added by both sides, equal by value, is kept once as the trunk's text. The
  separator before each inserted item is the one between the trunk array's last
  two items; with one item in the trunk it is the branch's own separator, and an
  empty trunk array takes the branch's inner text whole. Line endings follow the
  trunk's. So hand-written one-line entries, `1.0` or `\u00e9` elsewhere in the
  file do not block an append. A splice must parse, equal by value what the
  structural merge makes of the same three sides, and leave every trunk byte
  unchanged outside its insertion points and the nodes only the branch
  changed, or it is not resolvable. Any other change by both sides to one node
  (an append beside an edit or removal in the same list, one entry or scalar
  edited differently) is not resolvable, the reason naming its key path.
- `.json`, otherwise the structural three-way merge of base, trunk and branch. Objects
  merge per key (a key added by one side is kept; by both, kept once if equal).
  An array is base's items in order, then the trunk's appended items, then the
  branch's, an item appended by both kept once. A removal or change of an
  existing item while the other side also changed the array, a key removed by
  one side and changed by the other, or a scalar changed differently by both,
  is not resolvable. An item inserted before the end counts as a change. The
  output keeps the trunk file's indentation and trailing newline. Never a line
  union: a list whose last item has no trailing comma becomes invalid JSON.
  On this path a side (trunk, base or branch) that `JSON.stringify` with its own indentation and trailing newline does not reproduce byte for byte (`1.0`, `\u00e9`, compact or odd spacing) is not resolvable: the file "would be rewritten by the merge".
- any other file: both sides of each conflict hunk, the trunk's lines first,
  then the branch's, a line identical on both sides kept once. The hunks are
  read with `merge.conflictStyle=merge` forced, whatever the operator's git
  config says.

Then the result must hold: no conflict-marker line (`<<<<<<<`, `|||||||`,
`=======` or `>>>>>>>`), `.json` must parse, and `.js`/`.cjs`/`.mjs` must pass
`node --check`. A file without all three stages (added on both sides, or
deleted on one), or with a stage that is not a regular file (a symlink, a
submodule), is not resolvable; the verb also refuses a symlink. Any failure
escalates with the reason named per file (`(union-paths union not applied:
<file>: <reason>)`) and restores the checkout. The post-merge suite runs behind
a union merge as behind any merge, and the `[ticket MERGED]` notice names every
file resolved this way.

**Regen paths: files a script builds, rebuilt at the merge.** A branch that
edits a source and rebuilds a generated file (`web-dist/index.html`, built by
`npm run build:web`) conflicts in that file with every other branch that
rebuilt it; a union of the two bundles is meaningless, and neither side is
right. The lead names such files with
`[agent:team regen-paths <file>=<npm script> gen:<path> check:<path> …]`
(lead only): each `<file>` must be a file in the root and each `<npm script>`
a script in the root's package.json; `gen:` names a generator file and
`check:` the freshness test that pins the file, and an entry with neither is
refused, as is a file already on union-paths (and `union-paths` refuses a file
already on regen-paths). `off` clears, bare shows. Stored as
`"regenPaths": [{ "file", "script", "gen": [...], "check": [...] }]` in
team.json (1 to 16 entries; an invalid value is dropped with a warning,
`{ field: 'regenPaths', status: 'invalid' }`).

The verify-time merge check (before the review) still rejects a branch that
conflicts with the trunk in a regen file, as it does for any conflict (once per
ticket by itself, as described above); the
rebuild helps when the trunk moves after verify — two accepted tickets that
each rebuilt the file, or a trunk that rebuilt it while the ticket was in
review. The rebuild happens only where the would-be merge is built and tested on this
host (`merge-lane candidate` or `review-first`, and not while a test runner
with `gate:on` decides the suite — version 1 does not rebuild there; the
`post` lane merges straight into the checkout and escalates as before). When
a tip's merge conflicts only in CHANGELOG.md, union-paths files and regen
files, the loop takes the trunk side of each regen file, concludes the merge,
and after the LAST tip of the candidate is in (once per pair, not per ticket)
runs each named script once in the scratch checkout, stages only the declared
files, amends them into the last merge commit, and tests that commit as it
tests any would-be merge. The `[ticket MERGED]` notice names each rebuilt
file and its script.

The loop refuses to rebuild, and the conflict goes back to the hand exactly as
with no setting, when any of these holds: either side (merge base to the
candidate so far, or merge base to the branch), or a tip merged cleanly after
the conflict, changed the script's string in
package.json, its `pre<name>`/`post<name>` hook, or a `gen:`/`check:`
file (a later tip's change names that tip); the conflict on the regen file is not a plain content conflict (a stage
missing — delete/modify, rename, add/add — or a mode other than a regular
file); after the script ran anything but the declared files differs — a
tracked file changed, something undeclared staged, a new untracked file outside
ignored paths (the untracked `node_modules` link the loop itself planted is not
counted; a script that stages it is refused like any other staging),
or HEAD or its parents moved; a file the setting maps to a script that ran may
change even when it did not conflict, and is staged with the rest and named on the last
ticket of the batch that carried a rebuild; the script exits non-zero or
passes its time limit (2 minutes); or the scratch checkout lacks the build's
dependencies (the loop links the root's `node_modules` as it does for every
tree and never runs an install). A refusal after the script ran discards the
whole candidate; nothing of the attempt reaches the trunk.

Name only a file whose freshness test checks byte equality with a rebuild.
`docs/map/*.md` must not be named: `test/module-map-fresh.test.js` checks
structure, so taking one side there could drop reviewed text while the test
stays green.

**A branch cut before a release keeps its CHANGELOG line in Unreleased.** When
the trunk stamped a release after the branch was cut (a `## ` heading the merge
base lacks), the lines the branch added inside the base's `## Unreleased` would
land under the released version. The loop keeps the trunk's text exactly and
moves those lines under the current `## Unreleased`, after the bullets already
there, in branch order, skipping a line already present there. On a conflict it
resolves the merge that way; on a clean merge it amends the merge commit before
the post-merge suite runs, so the notice's sha is the one on the trunk and one
`revert -m 1` still undoes the whole merge. The notice names the file and the
line count. A branch that also edited released text or added a heading still
escalates on a conflict, with that reason.

**A green merge closes the ticket out by itself.** Once the post-merge suite
comes back green the loop runs the same teardown `[agent:task accept <id>]`
would have — retire the seat, remove the worktree, delete the branch — and the
`[ticket MERGED]` notice REPORTS that final state: one line saying `closed out`
when no CHANGELOG, suite or merge anomaly is flagged, otherwise a second line
opening `Closed out:`. Nothing is owed and there is no verb to emit. The accept's guards
are unchanged and all mechanical (the branch is an ancestor, the tree is clean,
the seat is one the loop minted), so on the happy path pressing the verb bought
a billed turn and some latency for a decision nothing was waiting on.

**You act when the loop could not finish.** There the same line opens `Step
owed:` and names why — a tree with uncommitted work, a standing assignee whose
checkout is not the loop's to remove, a removal or a branch delete that failed —
and `[agent:task accept <id>]` is yours to emit, exactly as before. It is also a
no-op, not an error, on a ticket the loop already closed out: it says so and
changes nothing. A merged ticket still owing that step ten minutes later gets one
reminder, and only one: leaving it open is a legitimate way to keep the tree.

**What `task accept` tears down.** The reply carries one of six arms, and
only the merged arm removes anything:

| reply says | arm | closes the ticket out? |
|---|---|---|
| `NOT accepted — the post-merge suite has not answered yet` | the merge is on the trunk and its suite is still running; a failing test reverts it | no, and nothing is touched — accept again after the MERGED or MERGE FAILED notice |
| `accepted — no ticket branch recorded` | worked in the shared checkout, so there is no tree or ref to remove; a one-shot seat is archived, unless it holds another open ticket (archived when that one closes); any other seat left as it is | yes |
| `accepted, but the merge check could NOT run` | git could not answer; treated as not merged | no — accept again once it can |
| `accepted, but branch X is NOT merged into` | the branch is not in the trunk | no — merge it, then accept again; on a report-only ticket move the commit to a code ticket or drop it instead |
| `stamped this ticket MERGE FAILED at` | the branch is an ancestor, but the loop gave up at a merge step, so that proves nothing | yes; the mark is cleared on every step. On `unverified` (and `revert-blocked` on an older row) the branch is already in the trunk, so a second accept is the one thing not to do before the trunk is verified |
| `accepted — merged into`, `accepted — branch X has 0 commits beyond`, or `is an ancestor of` with no `MERGE FAILED` clause | merged: the matrix below | yes |

A branchless ticket closed done by a one-shot seat is closed out at once and the seat archived; `task accept` on it is then a no-op, and a `task reject` on it reaches no seat and its ack says so.

On the merged arm, what goes depends on the seat and the tree:

| on a merged branch | seat | worktree | branch |
|---|---|---|---|
| loop-minted seat, tree clean (or no tree recorded) | retired, record dropped (kept only if the seat had already exited and the removal then failed) | removed | deleted only if still at the commit judged merged — refused if that removal failed or the branch moved |
| loop-minted seat, tree dirty after the seat exited | stopped, record kept as archived | kept | kept |
| loop-minted seat, checked-out commit on no local branch and not in the merged commit | stopped, record kept as archived | kept | kept |
| loop-minted seat, tree unreadable after the seat exited | stopped, record kept as archived | kept | delete attempted — usually refused |
| standing assignee, or no record — tree never inspected | untouched | kept | delete attempted — usually refused |
| loop-minted seat holding another open ticket | untouched | kept | kept |

A second accept after that other ticket closes finishes the cleanup. `[agent:task retry <id>]` is not a teardown: it removes no seat, tree or branch, and a ticket it sends back through review reaches this matrix only through the merge that follows.

`[agent:task reject <id>]` and `[agent:task cancel <id>]` on a ticket whose local verify suite is still running (a cancel reaches one only after a reject, since a ticket at verify is not open) stop that suite: its process group gets SIGTERM, then SIGKILL after 5 s (`SUITE_STOP_GRACE_MS`), and a suite lock still naming the stopped runner is released. The stopped run produces no verdict, escalation, suite notice or `suite-compare.jsonl` row, and the reply ends `— its running verify suite was stopped`. A gate:on box job is cancelled on the runner as for any verify that leaves its round, and a shadow job is cancelled on the runner too. The post-merge suite is never stopped by a cancel.

`[agent:task cancel <id>]` on a started ticket runs a teardown of its own, judged on the tree after the seat exited:

| on cancel | seat | worktree | branch |
|---|---|---|---|
| seat minted for this ticket, tree clean, 0 commits past the recorded fork point | retired, record dropped | removed | deleted only if still at the tip read before removal |
| seat minted for this ticket, commits ahead, tree dirty or unreadable, or no fork point recorded | stopped, record kept as archived | kept — the cancel ack says `kept <path> (<n> commits on <branch>)` or why | kept |
| seat minted for this ticket, no worktree (shared checkout) | archived | — | — |
| standing assignee, a seat minted for another ticket, or a seat holding another open ticket | untouched | kept | kept |
| backlog ticket (never started) | nothing attempted | — | — |

Destruction is gated on the tree read after the seat exited: a loop-minted seat is stopped first, and only then is its tree judged clean or dirty, so a file it writes on the way out keeps the tree. The branch is deleted by compare-and-swap (`git update-ref -d` against the tip read before the merge check, which is asked about that exact sha), so a commit made after that read keeps the branch, reported as `KEPT — it moved past`.

- A branch delete ordinarily fails wherever the tree survived: `git branch -d`
  refuses a branch any worktree still has checked out, and a tree removed by
  hand leaves a stale registration that only `git worktree prune` releases.
  Treat `could NOT be deleted` as a live ref.
- The `tree dirty` row keeps the branch on purpose, so a second accept after
  you commit or clear that tree can finish the job (on a report-only ticket:
  clear it; a commit there is held). On the `standing assignee`
  row the teardown gate never opens, however often you accept: clean that tree
  up yourself.
- A failed removal on the `tree clean` row can leave the tree with nothing
  naming it but the reply, because a live seat's record is dropped before the
  tree is touched. Copy the path out of the reply; `tickets.json` keeps it as
  `revival.worktree`, written once per ticket.
- `!! MERGE FAILED` tears down no tree and no branch unless the branch is
  demonstrably empty (0 commits against its recorded fork point). The loop
  undoes a red merge with `git revert -m 1`, which leaves the merge commit an
  ancestor, so the ancestor test answers merged over work no longer in the
  trunk's tree. The reply names the failing step: on `suite` the loop merged
  and reverted — confirm the trunk still has the merge; on `reverted` it was
  undone by hand and the reply is the same; on `unverified` accept is refused while
  the hold names the ticket (verify or unhold it); on `revert-blocked` (older rows) it
  merged and deliberately did not revert, so the trunk has it and a revert is
  owed — revert and re-review, never accept again; on `unexpected` the
  escalation says whether a merge was made; on any other step no merge commit
  was made.
- A commit count is evidence only against the ticket's recorded fork point.
  Against a fallback base the reply says UNKNOWN, which is not "empty": a
  fast-forwarded branch and one that never committed both count 0 there.

### 4. Project knowledge — the one file you are expected to write

The role prompts tell a hand how to *be* a hand. They cannot tell it that your
migrations live in `db/`, that the integration suite needs a running Postgres,
or that one directory is generated and must never be hand-edited. That is your
project's knowledge, and it belongs in an **append prompt**.

The shipped hand template names the stem `team-project`. Write it in your team's
own directory:

```
~/.clodex/teams/<name>/prompts/append/team-project.md
```

It rides into every seat whose template names the stem, and it belongs to this
team alone — two teams on one machine can each keep their own `team-project`.

The library path still works and is still the shared one:

```
~/.clodex/library/prompts/append/team-project.md
```

Use it for content that is genuinely generic across every team on this machine.
A team's own copy of a stem wins over the library copy of the same stem.

Clodex ships no `team-project.md` and `Create Team…` writes no skeleton —
deliberately. An empty placeholder would report as "resolved" while the seat
booted with nothing useful, which is worse than a visibly missing file. **The
missing file is the message**: a named, checked-for path rather than a
convention buried in a document.

Write it in your own words. What the project is, what the layout means, how to
run things, what breaks in non-obvious ways.

A team directory carries its own prompts, beside its `team.json`:
`~/.clodex/teams/<name>/prompts/system/<stem>.md` and
`~/.clodex/teams/<name>/prompts/append/<stem>.md`. A stem without a colon
resolves there first and in the library second; a `<plugin-id>:<stem>` ref is a
plugin reference and is unaffected. The library seeder never writes under
`teams/`, so a team's own copy is yours and no upgrade refreshes it under you.

## How a role finds its prompt

A seat's system prompt is the template's `systemPromptFile` when the template
names one; otherwise it is the role's `prompt`. For ticket and reviewer seats
there is one exception: if the template is the copy the team seeded for the role
(its stem is the role key) and the team has its own copy of the role's `prompt`,
the role's prompt wins. A role `prompt` that did not become the system prompt is
appended after the team block, so a role's briefing is never dropped: the
template supplies the persona, the role supplies the delta. When both name the
same stem it is applied once. This holds for ticket seats, reviewer seats and
`[agent:spawn … template:]` seats alike. Team preflight notes a role whose two
sources disagree, since only one of them is the system prompt. It also warns
when the template's system prompt resolves nowhere, because that seat boots with
no system prompt at all.

Every prompt stem preflight resolves out of a template — the `systemPromptFile`
and each append stem — is left alone when it is a plugin-namespaced ref, by the
same rule the runner applies (`<plugin>:<stem>`, an id before the colon): the
plugin holds that file, teams and the library never do, so checking it could only
produce a false miss. A role's own `prompt` is the exception and is still
checked, because a role prompt is read with no plugins at spawn, so a namespaced
ref there genuinely misses.

A role's `prompt` names a stem, and a stem resolves in two places: the team's own
`~/.clodex/teams/<name>/prompts/system/<stem>.md` first, then the shared library
at `~/.clodex/library/prompts/system/<stem>.md`. The three stock stems —
`clodex-team-lead`, `clodex-team-hand`, `clodex-team-reviewer` — ship as library
files, but create and role-add copy a role's prompt into the team, so a new team
reads its own fork rather than receiving upstream fixes. Which of the two answered is the **team** /
**library** badge on that role's row in the roles popover. Their names say "clodex" for historical reasons
only; nothing in their text does.

If you want a divergent prompt for one role on one team, point the role at a new
stem, or run **Gather** (above) and edit the copy it puts under that team's
`prompts/system/` — a copy is a fork, and stops receiving upstream fixes until
you delete it. The recommended change is smaller than either, though: leave the
role prompts as shipped and put
project specifics in the team's own `prompts/append/`. The role
prompts describe *behaviour*; the append describes *your code*.

## Team sandbox

A team's own docker box, so its seats can exercise **merged** code while the
desktop app keeps running the version you launched.

The lead binds one with `[agent:team sandbox [up|rebuild|down|status]
[ref:<ref>]]` — action defaults to `up`. It mints (or reuses) the box
`team-<name>`, points it at that ref with the team root as its work directory,
and brings it up. `rebuild` rebuilds the image first; `down` stops it; `status`
only reports. `rebuild` always recreates the container (a restart even at an
unchanged sha); `up` on a running box changes nothing and says so. Lead-only,
like every `[agent:team …]` verb, and refused with `sandboxes are not enabled
on this host` where the host has no sandbox support.
A team's repository is mounted writable in its box, so the box can change the
repository's git config and hooks; the app's own git calls ignore config-driven
commands, a plain `git` typed in that folder does not.
`up` starts the existing image and never rebuilds it. The image carries the commit
it was built from as a label; when that differs from the ref's commit, or the image
has no label, the reply reads `image is from <sha|unknown>, ref is at <sha>: run
rebuild` and `up @` names the image's commit, not the ref's. `status` adds the same
note. The version in `status`, `up` and `rebuild` is the one the box answers on its
wire; when it does not answer, the image label. A source folder whose git worktree
pointer is dead is renamed `src.stale-<n>` before the checkout; a successful
`rebuild` removes all but the newest two such folders.
The box's peer label is `<name>-team`: a label must be a usable origin (no spaces), so a stored label that is not one is normalised when the boxes are first read.

Only `up` and `rebuild` change the box's configuration, and they patch `ref`
only when you actually typed `ref:`. Omit it and the box keeps the ref it is
already tracking; `master` is a seed applied only to a box tracking none yet. So
a `status` or `down` after `sandbox rebuild ref:my-branch` leaves that branch in
place rather than quietly resetting it to master.

A box's CPU, memory, pids and shm limits and its platform are operator settings
in the Sandbox panel's Advanced fold; no intent can change them, and `sandbox
status` reports both, marked `(applied)` or `(pending)` until the next Start (Rebuild for platform).

Inside the box there is no docker, so a lead there gets `sandbox port …` and
`sandbox status` relayed to the desktop Clodex that owns the box: the intent
rides the claim path to `board@<CLODEX_HOST_LABEL>` (an env line the host
writes into the box's compose file) as a `sandbox` task envelope, and the host
answers with the same reply the desktop verb gives (`status` over the relay
reports state, ports, limits and platform only). The box is the principal, not
the sender: the host resolves the box from the wire peer that delivered the
envelope (its peer id is the box id), never from the message, and any seat in
the box reaches exactly what its lead does. The host acts only on a box whose
config carries `relay: true` — a host setting the box cannot write, set when
`[agent:team sandbox up|rebuild]` creates the team's box (a later up leaves it alone) and shown as a
checkbox in the Sandbox panel's Advanced fold. A repeated ref is answered with
`already applied: <the first reply>` and not re-run. `up`, `rebuild` and `down`
are never relayed, and a box built before the host label existed keeps the
`sandboxes are not enabled on this host` refusal.

A box can be provisioned declaratively with three bootstrap fields kept in its
config, each change recorded with its writer and seat: `[agent:team sandbox
bootstrap packages <pkg …>]` (Debian packages, apt-installed as root), `bootstrap
setup` (a root script, run once per image overlay) and `bootstrap start` (run as
the box user after the box answers `/healthz`), the scripts as the intent's body
closed by `[agent:end]`. `bootstrap show [field]` prints them, `bootstrap clear
[field]` empties them. Packages and setup apply on the next `sandbox rebuild`;
`start` applies on `[agent:team sandbox restart]` once the box was rebuilt with
bootstrap, which restarts the box container (every seat inside it dies and is
restored). A failed setup boots the box degraded: no seats are restored and
`sandbox status` says so. Inside the box, `bootstrap` is relayed to the host
like `port` (the script body rides the envelope and the host validates it as it
does the panel's; the history records the seat as `<seat>@<box>`); `restart`
stays desktop-only because it kills the asking seat. A `sandbox up`/`rebuild`
whose setup failed seeds no seats and says so; the Sandbox panel's Advanced fold
has **Start without hooks** for recovery, which skips both hooks for that one
start.

After a successful `up` or `rebuild` the box's coordinates land in
`~/.clodex/teams/<name>/sandbox.json`, mode 0600:

```json
{ "boxId": "team-clodex", "ref": "master", "sha": "…", "webUrl": "http://127.0.0.1:7810",
  "wireUrl": "http://127.0.0.1:7820", "token": "…", "webToken": "…", "startedAt": "…" }
```

`token` is the box's peer-wire secret and `webToken` its web-console secret;
both are minted into the box's `auth.env` on first `up` and reused after. They
are in that file, and in the 0600 files under the box's `tokens/` directory that
it mounts into the container, and nowhere else — not in the reply, not in the logs, not over
IPC — so a seat that needs to reach the box reads the file. `down` deletes it;
`status` never writes it. The Teams ▸ "<team> — sandboxed" menu row opens
`webUrl` with `?token=<webToken>` appended, so the console opens authenticated;
the Sandboxes panel's Open link and the Peers list's open-box action build the
same url in the main process, so the token never reaches the renderer. The box's
web page is opened from the desktop app only — a node's web page shows no control
for it, because the box listens on the node's loopback, which a remote browser
cannot reach.

The docker compose project is named after the box id (`team-<name>`), and the
box is OWNED by the Clodex instance whose compose file created it: docker's
`com.docker.compose.project.config_files` label on the project's containers
names that file, and `up`, `rebuild` and `down` refuse (`code: foreign`) when it
belongs to a different instance's user-data directory. A second Clodex on the
same machine whose registry carries a same-id box therefore sees it as inert —
`status` reports `foreign` with the owner's path and the Sandboxes panel shows
it read-only — and cannot stop or rebuild the live box from the wrong side.

`ref` and `sha` are what the box REPORTS, not what you asked for: an `image`
override set in the GUI wins over `ref:`, and the file then carries `null` for
both rather than advertising a ref the box is not running.

`up` and `rebuild` then wait for the box's own health check (up to 180s) and
seed it with two seats before replying: a `bash` shell in `/home/clodex`, and the
team's own LEAD, posted as `{ name, team }` so the box spawns it from the
manifest that was just shipped into it — its template, prompts, exec grants and
account-free roles all come from the box's copy, not from anything the host
guesses at.

The lead seat is always attempted — its auth may come from an env token or from a
login done by hand inside the box — and the reply ends with `lead <name> seeded`,
`lead <name> present` or `lead <name> NOT seeded: <status> <what the box said>`;
a refused lead is reported, not an error, so the rest of the box is still up. A
box built before the team arm existed reads the body as a plain seat spec and
refuses it with `invalid type "undefined"`, since a `{ name, team }` body names
no session type; that reply carries a hint to rebuild the box.
Seats that already exist are left alone, so a `rebuild` does not duplicate them.
If the box never gets healthy the reply is an error and `sandbox.json` stays put,
because that file is how you reach a box that is merely slow. A team copy that
fails is reported as `team NOT shipped: <why>` and does not stop the write —
`sandbox.json` still lands, with `teamDir` null.

### App ports

A box can publish ports for the app you develop in it. Each box's config carries
a `ports` list, edited in the Sandboxes panel's Ports rows:

```json
{ "ports": [{ "container": 3000, "host": 3000, "allInterfaces": false, "proto": "http", "label": "dev server" }] }
```

- `container` is the port the app listens on inside the box (1–65535, never one
  of Clodex's own in-box ports 8080, 7800, 7900); `host` defaults to it
  (1024–65535). `proto` is `tcp` (the default, shown as a copyable
  `localhost:<host>`), `http` or `https` (shown as a link).
- The app must bind `0.0.0.0` inside the box; a server bound to `127.0.0.1`
  there is unreachable from the gateway.
- Saves are refused, never bumped, when a host port is under 1024, is listed
  twice, is one of this box's Clodex host ports, is one of the app's own (the API
  proxy's, the peer wire's, or the web page's `CLODEX_WEB_PORT`), or is published
  by another started box (the refusal names that box and suggests the next free
  host port).
- A save that adds or changes an entry on a running box is stored only after
  Docker accepted it. On a refusal the old list stays and is applied again, and
  the reply carries Docker's reason. A stopped box stores the list unchecked
  against Docker.
- The ports are published by a separate gateway service, `<box>-ports`, in the
  box's compose file. Saving while the box runs recreates only that gateway
  (`docker compose up -d --no-deps <box>-ports`, or `rm -sf` when the list
  becomes empty); the box and its seats keep running. A mapping change drops
  every connection through the gateway, websockets and database clients
  included.
- `allInterfaces` publishes on `0.0.0.0` instead of loopback, which reaches
  every interface of this machine, including VPNs. Only the panel can set it,
  and changing the container or host port of such an entry turns it off.
- Each apply records `[{ container, host, proto, allInterfaces, applied, error?,
  url? }]` in `sandbox-ports.json` beside the box's compose file, which the
  panel's published / pending / failed chip reads, and copies it to
  `~/.clodex/sandbox-ports.json` inside the box (`<stateDir>/dot` on the host)
  for seats to read. `applied` means Docker bound the port, not that the app
  answers.
- The gateway runs `/app/sandbox-port-forwarder.js` from the box's own image. A
  box on an image that predates app ports (an older `image` override, or a `ref`
  from before the feature) has no forwarder: its gateway restarts in a loop while
  the entry still reads `published`.
- With a remote Docker (`DOCKER_HOST` set, or a `docker context` other than
  `default` / `desktop-linux`) the record carries no `url`: the port is on the
  Docker host, not this laptop, and the panel shows the port to copy.
- UDP and host networking are out of scope.

The lead can publish ports by intent on its own team's box:
`[agent:team sandbox port add <container>[:<host>] [proto:tcp|http|https] [label]]`,
`[agent:team sandbox port rm <container>]` and `[agent:team sandbox port list]`.
`add` appends a loopback entry (an already-listed pair is a no-op that names the
existing entry), `rm` removes every entry on that container port, and both apply
at once on a running box. Each reply is the entry's row, e.g.
`port 3000 → localhost:3000 (http, published)`, `(failed: <docker error>)` or
`(pending: box not running — sandbox up applies)`; a refusal comes back
verbatim. `list` prints every row, and `[agent:team sandbox status]` adds the
same rows (or `ports: none`) after its status line. The intent is loopback-only:
`allInterfaces` is panel-only, and the intent can neither set it nor change or
remove an entry that carries it. Unlike `sandbox up`, which is refused
inside the box, `sandbox port` from a lead seated there is relayed to the desktop
Clodex that owns the box (see above). Label words may not contain `:`, which the parser reads as a key.

### Box definition

A team keeps one Dockerfile for its test box at `teams/<name>/box/Dockerfile`,
lead-owned like the rest of the team dir, so no hand's branch changes it. The box
is a plain container the tests run in; it does not contain Clodex, so any image
will do, and stages feed each other through `COPY --from=`. A file may still
build on the Clodex base with `ARG CLODEX_BASE` and `FROM ${CLODEX_BASE}`, as
`init` generates. The check is a form check (a lint) and builds nothing (a suite
runner with box builds on does that): it refuses a file with no `FROM`, `# syntax=` and `# escape=`, `COPY`/`ADD`
without `--from=` (there is no build context: the definition is one file),
secret and ssh mounts, secret-looking lines (in `RUN` heredocs too), and a file
over the cap. A box definition is at most 64 KiB and 1000 lines, on both the team
and the runner; a runner older than this release refuses definitions over 16 KiB.

- `[agent:team box set]` + the Dockerfile as body, closed by `[agent:end]`: a
  refused body leaves the stored file as it was.
- `[agent:team box set file:<path>]`, no body: reads the Dockerfile from a file
  and stores it exactly as the body form would (same form check, rev and
  definition hash); the reply also names the file and its byte count. The path
  is relative to the team root, or absolute inside it, and must still be inside
  the root after symlinks resolve. Refused: a path outside the root, a missing
  file, a directory, a file over 64 KiB, and `file:` together with a body; every
  refusal leaves the stored file as it was.
- `[agent:team box init]`: generates the first Dockerfile from the team sandbox
  bootstrap (`packages` and `setup`; `start` stays runtime-only). Refused when a
  definition exists (`box clear` first) or the team has no sandbox box config.
- `[agent:team box show]`, or bare `[agent:team box]`: `rev` and the definition
  hash on the first line, then `generated from bootstrap <hash>; edited since:
  yes|no` (or `not generated from bootstrap`), then one `docker build` line to
  run by hand (`-t clodex-box:<hash12> --label clodex.box=<definition hash>`; the label is how a test runner
  finds the image for this team's jobs — see peering.md, "A job names its
  image"; `--build-arg CLODEX_BASE=…` only when the file declares that ARG),
  then the file.
- `[agent:team box clear]`: removes the file; the rev count continues.

`rev` starts at 1 and goes up by one on every `set` or `init` whose text,
with CRLF read as LF and one trailing newline, differs from the stored one; an
identical `set` writes nothing. The definition hash is the sha256 of that text,
a hash of the definition only, not of any built image. `box.json` keeps the 20
most recent prior definitions with their rev, hash and text: that is the
recovery path. A damaged `box.json` is kept beside it under a `.corrupt-` name
at the next set, init or clear, and the rev then restarts at 1.

## Scaling the team

Roles are cheap. Add one in the roles popover — right-click your team's header in the sidebar —
give it a `template` and a `brief`, and the lead can dispatch tickets to it by
name.
From the lead, `[agent:team role-rm <role>]` and `[agent:team role-rename <from> <to>]`
remove or rename a role; both are refused while a seat or an in-flight ticket uses
it, and for `lead` and `reviewer` (the app can remove `reviewer`).
Two seats can hold the same role; a ticket assigned to a role that has a
worktree `dispatch` mints a fresh branch and a fresh seat per ticket, which is
what keeps parallel work from colliding in one checkout.

When a ticket seat fails to spawn after its branch was cut, the tree it made is
removed (or left in place when the removal fails), the branch is kept, and the
ticket stays assigned to the role. The next `task assign` or `task start` reuses
what is left: a tree git still lists on that branch, unheld, is adopted, and a
branch without a tree gets a new tree on the same branch, never a second branch
or a `-2` copy. The fork point is the merge base of the branch and the base
branch, so the record carries branch, tree and base as a clean start would, and
`task done` enters verify. A ticket that reaches `task done` with no branch on
its record, from a seat of a worktree-dispatch role whose cwd is a worktree of
the team root on a branch named for the ticket id (`<id>` or `<id>-…`), adopts
that branch and is verified as normal; any other ticket with no branch on its
record closes without review. Either way the report of such a ticket wakes the
lead at once, unless it is a report ticket.

Where a ticket tree goes: by default beside the root, as `<root>-<branch>`. With
`worktrees: in-root` in team.json, or when unset inside a sandbox box, it goes
under `<root>/.clodex-wt/<branch>` (excluded via `.git/info/exclude`), because the
box's `/` is a small image overlay. What survives a rebuild is `/data`,
`~/work`, `~/.clodex`, `~/.claude`, `~/.codex`, `~/.config` and
`~/.local/share`; everything else (apt packages, `/run`, `/etc`) is the overlay —
use `sandbox bootstrap` for those. `worktrees: sibling` keeps the default even in
a box.
`[agent:team worktrees sibling|in-root]` (lead only) sets it; bare
`[agent:team worktrees]` shows the effective value and whether it is set or
derived from the box flag. Existing trees are not moved.

A team can cap its concurrent one-shot hands: a seat of a `worktree` or `spawn`
role counts only while it holds a started ticket not yet accepted and is not archived,
whether live or minted and not yet up; standing seats do not count. `maxHands` in
team.json is a positive integer, or `null` for off. Unset, the cap is off on the
desktop and, inside a sandbox box, half the box's vCPUs (at least 1) — the
cgroup `cpu.max` quota when bounded, else the CPU count. A `task start` (or
`task add … start`) past the cap parks the ticket with `parkedBy: cap`; `task
list` marks it `(parked: cap n/n)`, and when a one-shot hand retires or dies
the oldest cap-parked ticket starts, its ack prefixed `cap freed:`; the
minute ticket sweep retries too, so a failed spawn, a restart or a lead that was
down when the hand left does not strand it. A ticket the
lead parked with `task park` is never auto-started. `[agent:team hands <n|off>]`
(lead only) sets it and starts any cap-parked tickets the new value allows; bare
`[agent:team hands]` shows the effective value and its source, then one line
counting cap parks in the last 7 days with the median and longest wait.

The ticket's `events` record the cap: `cap-park` (time and the `live/cap`
reading, written once per park, not on a repeated refused start), then either
`cap-start` when it starts (by `task start`, the cap-freed auto-start or `task
assign` to the same target) or `cap-drop` when it is cancelled, reassigned or
unparked with `task park` first; both carry `waitMs` since the `cap-park`.

A team can name a peered node as its test runner (a node started with
`CLODEX_SUITE_RUNNER=1`, see docs/peering.md). The setting lives in team.json:

```json
"testRunner": {
  "peer": "runner-1",
  "hands": "off | full | all",
  "gate": "off | shadow | on",
  "wire": "push | pull",
  "setup": { "run": "npm ci", "key": ["package-lock.json"], "paths": ["node_modules"], "timeoutMs": 900000 },
  "env": { "NODE_ENV": "test" },
  "box": true
}
```

`peer` follows the session-name grammar; `hands` and `gate` read `off` when absent.
`setup.run` is at most 2,000 chars; `key` (at most 16) and `paths` (at most 8) are
relative paths without a `..` segment (the runner also refuses, at use, a `paths`
entry that passes through a symbolic link in the job tree or the cache entry, so
it never moves, removes or mounts a folder outside the job: the job ends
`setup-failed` with the entry named); `timeoutMs` is 10 s to 30 min; `env` has at
most 32 keys matching `^[A-Z_][A-Z0-9_]*$` with string values of at most 1,000
chars. Any other key, or one value out of bounds, drops the whole setting: it is
never applied in part, the load warns once, and `team.droppedFields` carries
`{ field: 'testRunner', status: 'invalid' }`. An unknown key in `testRunner` itself
(a newer version's setting, which may make the merge check stricter) also adds
`unknownKey`, and `[agent:team runner]` and the runner line of the Team
dialog read "off: team.json testRunner holds a setting this version does not know
(<key>); a newer Clodex probably wrote it. Suites run here until this node is
updated or the key is removed." A key that does not match
`^(?!\.+$)[a-zA-Z0-9._-]{1,64}$` is printed as "one unknown key". `setup`, `env` and `box` are edited in
team.json only. `env` reaches every suite run of the team, on a runner or on the source
machine, with the map of the run's kind over it (see `hand-env:` below).

**Link folders without a runner.** `"linkPaths": ["pkg/node_modules"]` is a key of
team.json itself, beside `testRunner`, and is edited in team.json only: at most 16
relative paths by the rule of `setup.paths`, duplicates removed. It names folders,
not a command. The loop links each one from the team root into the checkouts it
makes itself (the would-be merge, a pair of them, the trunk commit measured under a
red one, the pre-merge checkout, the staging checkout and a promotion tree), with or
without a runner, together with the entries of `setup.paths`; `node_modules` at the
root is linked by its own rule and is skipped here. A hand's ticket tree does not get
these links. An invalid list is dropped whole: the load warns once and
`team.droppedFields` carries `{ field: 'linkPaths', status: 'invalid' }`.

`[agent:team runner off]` takes the whole `testRunner` block out of use and parks it
(see below), and first copies the `setup.paths` of a valid block (all but
`node_modules`) to the end of `linkPaths`, so the loop's checkouts keep their links.
When the merged list would not be valid, for example more than 16 entries, `off` is
refused and nothing is written. The reply names the keys parked and the folders kept.

**Parked runner settings.** `off` moves the block, as it stands in the file, to a
top-level key of team.json:

```json
"parkedRunner": {
  "gen": "0a1b2c3d",
  "peer": "runner-1",
  "wire": "push | pull",
  "peerId": "<id of the peer row, push only, when the peer was known>",
  "at": "2026-12-29T18:00:00.000Z",
  "block": { "peer": "runner-1", "hands": "full", "setup": {} }
}
```

`gen` is new at each park. Nothing reads the parked block but a restore: no job, link
or env uses it, `team.runnerParked` carries only the generation, peer, wire, time,
whether a row id was stored and key names (`{ invalid: true }` for an entry of another shape, with a `droppedFields`
row), and the key is never copied into the team's sandbox box. `off` with settings
already parked and no runner set changes nothing.

The settings come back when the lead names the same runner:

- push: `[agent:team runner <peer>]`, when the name resolves to the peer row whose id
  was stored. The row's label or URL may have changed. The row is the operator's
  configured destination, not the machine: a URL edit can point the same row at
  another machine, and Clodex cannot tell. A row deleted and added again is another
  row, and a block parked while its peer was not known has no id: neither comes back
  by a naming, whatever the name.
- pull: `[agent:team runner <name> restore]` only. A runner that dials in is known by
  its name alone, so another node with the same name would get the old install command
  and env; the word says the lead means those settings.

Nothing comes back across wires. A restore never turns delegation on: it writes
`hands: "off"` and leaves out `gate`, `pool` and `fallback` (`hold` needs the gate).
A restored lane can be run again whatever `hands` says, and a restored `env` again
reaches the team's runs on this machine, as with any runner set. The block must pass
the check a live one passes; when it does not, the reply names the key and nothing is
written.

Naming any other runner while settings are parked is refused. `[agent:team runner
drop]` (lead only) deletes `parkedRunner` and nothing else, and is refused when nothing
is parked; after it a naming starts fresh. A restore or a drop that saw another
generation than the file holds is refused. When a hand edit leaves both a
`testRunner` and a `parkedRunner`, only the live one is used: a naming changes the live
one and says the parked one is untouched, `restore` and `off` are refused, and `drop`
deletes the parked one. Bare `[agent:team runner]` shows what is parked. Park, restore
and drop each write one log line with the seat, the runner, the key names and the
generation, never a value. `drop` is reserved like `off`: a peer called `drop` cannot be
named as the runner.

`shares` lists at most 8 `{ "share": "<name>", "version": "<v>" }`
rows: `share` follows the session-name grammar and is unique, `version` matches
`^[A-Za-z0-9._-]{1,64}$`, and any other key (there is no destination field) is an
invalid key, so the whole setting drops as above. A box job of the team asks the
runner for each share by name and version; the runner binds the owner's folder
read-only at `/job/tree/.shares/<name>` for the test command (not for setup).
`.shares` at the tree root is reserved: a tree that tracks one, or whose setup
creates one, is refused on the runner (`box-failed`). Native jobs ignore shares.
Before submitting a box job the lead reads the runner's `info.shares` and ends
the run `unknown: runner has no share <name>@<version>` when one is missing; a
pool member lacking one is not eligible for a box job. The version is the
runner owner's assertion: Clodex does not hash the folder.

`[agent:team runner share <name> <version>]` (lead only, once a runner is set)
adds the row for that share or replaces its version; `[agent:team runner share <name> off]`
removes it. The name and version are checked by the same rule as team.json
(`normalizeRunnerShares`), and a ninth share is refused. Bare `[agent:team runner]`
adds a `shares:` line naming each share asked for as `<name>@<version>` and
whether the runner's `info.shares` offers that name at that version: `offered`,
`not offered` or `runner unreachable` (per member on a pool). The folders
themselves are still set only in the runner's Preferences.

`box` is a boolean and reads `false` when absent; any other value drops the
setting. `box: true` asks the runner for a container box on `gate:shadow` runs
and on routed hand runs, which send the same box value (`_handBox`) and `shares` as a gate run: for a team with no box definition the lead reads
the runner's `info.box` first and, unless it is `ready`, ends the run `unknown: runner has no box: <why>` without
submitting. The submit carries `isolation: 'container'`, and a done job whose
stamp (`env.isolation === 'container'`) does not match the ask, either way,
reads `unknown: box mismatch: asked <container|native>, runner ran <isolation>`.
Comparison rows carry `localEnv: {os, arch}` and
`remoteEnv: {os, arch, isolation, imageId}`; a cross-platform disagreement is
still counted as one. `[agent:team runner]` appends the box state and, beside the
counts, both platforms; with `box: true` the tally shown is the box's env key. On a reachable runner whose info has no `box` (one that picks images by label), a `box: true` team's tally counts the comparisons whose runner stamp names the team's definition hash, shown as `box definition <hash12>` with the newest stamped `image <id12>` when there is one; a team with no box definition gets `box comparisons: none` and the reason.

`[agent:team runner <peer>]` (lead only) sets the peer: it must be a known peer;
an offline one is accepted with a warning, one online without the `suite`
capability is refused, and so is another runner while settings are parked (see above). A first peer starts at `hands:full`, a first runner that
dials in at `hands:off`; replacing a runner keeps the stored `hands`.
`[agent:team runner hands:off|full|all]` sets the mode once a peer is set;
`[agent:team runner off]` takes the runner away and parks its settings (see above); bare `[agent:team runner]`
shows the peer, the mode, and whether the runner is reachable, with its queue
length and environment identity. `full` sends full-scope hand runs
(`clodex-run-tests`) to the runner and keeps own-scope and named-file runs local; `all` sends
both. The decision is `route()` in suite-client.js. On a pool, a routed run
picks its member with the gate's pick (`_handRunners`, with the team's box and shares under `box: true`) among every
member, push or pull (a pull member that is not attached is not live), and goes
through that member's wire (`_runnerVia`); it is picked again once when
that member refuses or is unreachable before accepting, and is rerouted once,
as a gate run is, when its runner is lost after accepting; with no pick it
goes to the first member. A pick counts the jobs a member has accepted but not
yet queued or started (the runner's info `pending`: awaiting its pack, waiting
on a box build) and the jobs this node has sent it that its info does not show
yet, so jobs sent at once spread over free members. Every pooled pick logs one
`suite-client` line naming the job, the chosen member and each member's rank
inputs or `skipped: <reason>` (`no answer`, `timeout`, `not connected`, `no box for this
job`, `refused`), and `(box state not known yet)` after the box tier of a member that answered `probing`; the run's ledger row carries `pick: { chosen, skipped, boxUnknown }` (`boxUnknown` lists those members, present only when there are any), and
a hand digest ends with `(pool: skipped <member>: <reason>)` when a member was
skipped. Because the loss is counted for every routed run, a
single runner that stops answering ends a hand run as `result unknown` after
150 s instead of at the run budget. A routed run prints the same digest a
local one would, followed by `(runner <name>)`, or `(rerouted from <old> to
<new>)` after a reroute; a run the runner cannot complete (unreachable,
timeout, disconnect, restart, tree mismatch, a lost runner with no reroute
left) prints `result unknown — …` naming the last runner tried and exits
non-zero, never a green line and never a local fallback. `{"local": true}`
in the payload runs it here, records `override:'call'` in the suite ledger and
leaves a `ticket-loop` traffic row to the lead. A routed hand run waits at most
15 minutes (unless `queue:` sets it) for the runner to take the job (queue and upload) and at most its
run limit (21 minutes unless `run:` sets it) plus the setup slack below for it
to run; past either it is cancelled and reported unknown.

`[agent:team runner run:<minutes>|off]` (lead only, a runner must be set)
stores `testRunner.runMs`: how long one suite may run on a runner, whole
minutes from 1 to 90; anything else is refused naming the range, and `off`
returns to the 21-minute default. A hand-written value outside that range is
dropped with a warning and the rest of `testRunner` is kept. The runner has
its own maximum for a job with no lane, advertised as `limits.maxTimeoutMs` in
its info answer (90 minutes; a runner that advertises none is older and stops
at 36) and shown as `run max` on the bare line. When `runMs` is above it the
home sends no job and does not shorten the run: the run is undecided with a
reason naming the runner, its maximum and the team's setting, so
`fallback:home|hold` applies as for any other undecided run. Gate runs
(shadow, box decide and a reroute of either) then send it as the job's
`timeoutMs` and grow their budget, and the box guard, by `runMs` minus 21
minutes when it is longer; with no key the job body is unchanged. Hand runs
send it as `timeoutMs`; their run budget is `runMs` plus the setup slack
(`handSlackMs`: the team's `setup.timeoutMs`, at least 15 minutes, plus 2),
because the client counts from the job's `setup` while the runner's kill
counts from `running`, so a killed run comes back with its last output instead
of being cancelled first. For a call that routes to the runner, the
`clodex-run-tests` exec ceiling adds that slack plus 2 minutes
(`handExecSlackMs`) and `runMs` minus 21 minutes; a call that runs here keeps
the plain ceiling. A `box: true` team's routed hand run that sends a box
definition may make the runner build the image, as a gate run does: the
client's budgets restart once the build ends (the build itself is bounded by
`BUILD_BUDGET_MS`), and the exec ceiling adds the 15-minute queue budget plus
the 25-minute build budget. A box hand run that the runner cannot serve in the
box (`runner has no box: …`, `runner has no share …`, `box mismatch: …`) prints
`result unknown — …` naming the runner and is never run natively; a boxed
result's digest appends `(box <isolation>, image <id12>)` after the runner.
The home suite's kill timer does not change. A runner that still answers
`bad timeoutMs` to a `timeoutMs` at or under the maximum the home counted for
it (a runner older than the 36-minute limit) reads `runner refused the job:
bad timeoutMs — the job asked for <n>ms, the runner's ceiling is lower and its
info route does not report it`, class `outcome-unknown`.
`[agent:team runner hand-env:KEY=VALUE]` (repeatable on one head line) merges
into `testRunner.handEnv`, `hand-env:KEY=` drops one key and `hand-env:off`
clears all; `verify-env:` and `merge-env:` do the same for `testRunner.verifyEnv`
and `testRunner.mergeEnv`. Names follow `env` (`^[A-Z_][A-Z0-9_]*$`) and `env`
with each of the three maps holds at most 32 names. A run gets `env` with the
map of its kind over it: hand runs `{ ...env, ...handEnv }`, the verify run
`{ ...env, ...verifyEnv }`, the post-merge suite `{ ...env, ...mergeEnv }`, and
never another kind's map. This holds on the runner and on the source machine
alike (a verify or post-merge that falls back home, a hand's local run); a
runner refuses a job whose env names `PATH`, `HOME`, `TMPDIR`, `LANG`, `TZ`,
`USER`, `LOGNAME`, `SHELL`, `ELECTRON_RUN_AS_NODE`, `GIT_CEILING_DIRECTORIES`
or any `CLODEX_*` key, and a local run leaves the same names out and never lets
a team value replace a `CLODEX_*` key it sets; it lists each name it left out, with
its reason, on its ledger start row (`envDropped`) and on one `team env not
applied here: PATH (reserved), …` line in the hand's digest or the lead's
verify or merge notice. The env tokens may share one head
line, never with a peer, `hands:`, `gate:` or `fallback:`. Bare
`[agent:team runner]` shows `run <n> min` (or `run 21 min (default)`) and the
`hand-env`, `verify-env` and `merge-env` names and values after the gate mode.

`testRunner.lanes` names up to 8 long test lanes, `name → { argv, env, runMs }`:
the name and each `argv` word follow the runner's lane rule (`laneRefusal` in
suite-runner.js, docs/peering.md's Long lanes), `env` follows the job env rule
(`jobEnvRefusal`: no reserved or `CLODEX_*` key), and `runMs` is whole minutes
from 1 to 240 in ms (`normalizeRunnerLanes` in team-manifest.js). An invalid
lane is dropped alone, with a warning, and bare `[agent:team runner]` names it
and why; the ordinary `run:` maximum of 90 is unchanged.
`[agent:team runner lane <name> run:<minutes> env:KEY=VALUE …] <arguments>`
(lead only, a runner must be set) sets or replaces a lane, its argv being the
words after the bracket (none is allowed); `[agent:team runner lane <name> off]`
removes it; bare `[agent:team runner]` ends with a `lanes:` line giving each
lane's minutes, argv and env names.
A seat runs a lane with `clodex-run-tests`'s `lane` field. It is always a routed
run on the team's runner or pool, whatever `hands` says, and never local: no
runner, an unknown lane name (the refusal lists the defined ones), `files`,
`scope`, `shots` or `local` beside it, a dirty tree, a runner that does not
answer at once (a lane run never waits for an unattached runner), one whose
info advertises no `lanes`, or a lane whose `runMs` is above the advertised
`maxMs` is refused with that reason, and a 429 `lane busy` reads `this team
already has a long run on <runner>`. The home resolves the lane when it builds
the job: `lane: { name, argv }`, `timeoutMs` = the lane's `runMs`, and env
`{ ...env, ...handEnv, ...lane env }` are frozen in the body, so a later edit
touches no queued or running job. The run budget and the exec ceiling use the
lane's `runMs` in place of `testRunner.runMs` (`ceilingRunMs` in the exec
handler), and the polls keep the runner's lease alive for the whole run. A
lane run is never repicked, rerouted, moved or resubmitted: a lost connection,
a restart or any other ambiguous end is `result unknown`. A green reply is one
line: `lane <name> on <runner> at <40-char commit>: pass <p>, fail <f>, tests
<t>[, skipped <s>], <n>s wall`; red, timeout and no-summary keep their wording
headed `lane <name> at <commit>:`. The skipped number is the last stdout line that starts, after an optional `#` or `ℹ`, with `skipped` in any letter case, an optional colon and a number, then ends or continues after a space (`skipped: 2`, `# skipped 2`, `SKIPPED: 37 tests not run`). The loop's verify, post-merge and shadow
runs never read `lanes`.

`[agent:team runner queue:<minutes>|off]` (lead only, a runner must be set)
stores `testRunner.queueMs`: how long a job may wait for a free slot on a
runner, whole minutes from 5 to 120; anything else is refused naming the
range, a repeated `queue:` is refused, and `off` returns to the defaults. A
hand-written value outside that range is dropped with a warning, as `runMs`
is. There are three waits, and the key moves all of them:

- hand runs (`HAND_QUEUE_MS`, 15 min): the channel host's queue budget
  becomes `queueMs`; its whole budget, the `clodex-run-tests` exec ceiling and
  the box-build term of that ceiling grow by `queueMs` minus 15 minutes when
  it is longer.
- shadow gate runs (`TICKET_SUITE_LOCK_WAIT_MS`, 90 min): the queue budget is
  the larger of 90 minutes and `queueMs`, and the whole budget grows by the
  same difference. A shadow run never decides a ticket and the loop does not
  wait for its remote half, so nothing else moves.
- deciding gate runs (`gate:on`, `BOX_DECIDE_QUEUE_MS`, 5 min, verify and
  post-merge): the queue budget becomes `queueMs` (`_gateQueueMs`, held to 5
  to 120 minutes), and the whole budget grows by `queueMs` minus 5 minutes.
  The decide guard grows by twice that, since a first build waits in the
  queue before its run budget starts.

With no key every budget and timer is today's. Bare `[agent:team runner]`
shows `queue <n> min hands, <g> min gate` after the run limit, or
`queue 15 min hands, <g> min gate (default)` with no key; `<g>` is the queue
budget the team's gate mode uses: the shadow wait under `gate:shadow`, the
deciding one otherwise (5 minutes by default). The runner keeps a queued job for as long as the source polls it
(each poll renews its 2-minute lease); on the pull wire each poll is its own
desk call with its own deadline, so no call ttl caps the wait.

`[agent:team runner exclusive:on|off]` (lead only, a runner must be set)
stores `testRunner.exclusive: true`, or removes it; any other value and a
repeated `exclusive:` are refused, and a hand-written value other than `true`
is dropped. With the key, every job the team sends to a runner (hand runs that do not pass `alone: false`,
shadow and deciding gate runs, and their repicks and reroutes) carries
`exclusive: true`, and bare `[agent:team runner]` shows `exclusive on`. The
runner starts an exclusive job only when nothing is running there, and starts
nothing beside it until it ends; its build, if it has one, holds the runner the
same way. When the first job in queue order is exclusive and cannot start yet,
no job behind it starts, so the runner drains toward it; a later post-merge or
verify that is not a shadow run still sorts ahead of a queued exclusive hand job
until that job has waited 30 minutes. This is a scheduling
request, not a resource limit: a box container has no CPU or memory limit.
While an exclusive job runs, the runner's info reports every slot in use, with `slots.held: 'alone'`; the
activity snapshot still counts the jobs actually running. With more than one
member, `pickRunner` sends an exclusive job first to a member that honours
the request, then to one with nothing running and nothing queued, then by the
usual order. A runner's owner can turn the request off with
`clodexctl patch testjobs --exclusive ignore` (`honour` turns it back on; the
same local-only rule as `--slots`): such a runner admits the job as an ordinary
one. The job's poll body and activity row say `exclusive: honoured|ignored`
(with `exclusiveReason: mode|lane` beside `ignored`; a long-lane job never runs
alone),
the source's suite-runs end row records `honoured`, `ignored` or
`unsupported` (an older runner that drops the key), with
`exclusiveReason` when the runner sent one, and the hand digest or
the gate's `(box)` note says the job did not run alone for the last two.
A hand overrides the setting for one run with `clodex-run-tests`'s `alone`:
`true` asks for the runner alone on a team without the key, `false` submits
without the flag on a team with it, so that run may overlap other jobs; the
end row records `exclusiveRequested` and `exclusiveFrom: 'call'`, and the
digest says when the call differed from the team setting. Gate runs always
follow the team setting. The owner's `ignore` switch is not a fairness
control: it serves the runner's owner, not the teams sharing it. A hand that
declines alone on a timing-sensitive run can get a flaky red.

`[agent:team runner arch:any|arm64|amd64]` (lead only, a runner must be set)
stores `testRunner.arch` as `arm64` or `amd64`; `x64` and `x86_64` are taken
as `amd64` and `aarch64` as `arm64`, `arch:any` removes the key (the
default), and any other value or a repeated `arch:` is refused with the valid
set. It compares the box's execution architecture, not the host's: for a box
job the architecture in the box identity a member's info reports (`info.box.env.arch`,
the image's, which always equals its Docker daemon's), for a job with no box
the runner's `info.env.arch`; both sides go through `dockerArchOf`
(suite-box.js). `pickRunner` excludes a member of another architecture
(`box is <arch>, the team requires <arch>`) and one whose architecture is
unknown (`architecture unknown, the team requires <arch>`) — unknown never
satisfies. A member that has not built the box yet answers `building` or
`can-build` with its Docker daemon's architecture (`info.box.arch`), which is
compared instead; a `probing` answer, and a `building` or `can-build` answer
from an older runner that does not send `arch`, stay unknown and are not
picked. Every pick honours
it: the deciding gate (`_boxDecide`), the shadow run, hand runs, repicks,
reroutes, moves and the retry sweep, and a team whose runner is one peer is
checked the same way, so a single runner then gets the pool's pick line, its
box sightings and a pick record on its ledger rows. A member excluded for
architecture is never sent a job, and neither is one still `probing`: when no
member was chosen and one was probing, the pick waits 2.5 s (the runner's own
probe wait, by which its probe has settled into its cache) and runs once more;
if a member is still probing and no other can take the job, a gate run is
undecided with the transient, retried `runner-unreachable`, a shadow run is
skipped as `probing` and a hand run's result is unknown. A repick after a
failed call falls back to the member that failed, which was picked under the
requirement, so a single runner keeps being asked as with no key.
With the key set and no member qualifying, the outcome depends on why: when
every member was excluded for architecture (another one, or unknown from a
member that answered and is not probing), nothing is sent: a gate run is undecided with code
`arch-mismatch` (`no runner of the required architecture`, deterministic, not
retried), which then follows `fallback:home|hold` as any other code; a shadow
run is skipped as `arch-mismatch`; a hand run runs here, as with the runner
off, and its digest ends `(ran here: no runner of the required architecture
<arch>)` with the pool's skip reasons. When at least one member was excluded
for another reason (not connected, no answer, no box, a missing share), the
job goes to the first such member, as it goes to the first member with no
key, and the outcome is that member's (a transient `runner-unreachable` that
is retried, `definition-mismatch`, …), since it may be the matching one. Bare `[agent:team runner]` shows
`arch <value>` when set; on a pool without the key whose members report more
than one known architecture it adds `runners of mixed architecture: <peer>
<arch>, …`. A matching architecture is necessary but not sufficient for stable
browser layout: the browser build, the fonts and the rest of the image's
contents still decide it.

The requirement also travels with each job: every submit of a team with the
key — the gate run, the shadow run, verify and post-merge, hand runs, and the
resubmits of a retry, repick, reroute or move — carries `arch: <arm64|amd64>`.
A runner validates it (`bad arch` otherwise) and, before it accepts or queues
the job and before any box build, compares it with the architecture the job
would execute on: its Docker daemon's for a box job (unknown when the daemon
cannot be read), its own `env.arch` for a job with no box. A mismatch or an
unknown answers 409 with code `arch-mismatch` (`this runner runs
<os>/<arch>, the job requires <arch>` or `this runner's architecture is
unknown, the job requires <arch>`), with no job, slot, ledger row or build.
A gate run maps it to the same deterministic `arch-mismatch` as the pick and
does not resubmit to that runner. The requirement is enforced by runners from
this version on; an older runner ignores the field and accepts the job as
before.

The requirement is enforced at three points: the pick (`pickRunner`), the
runner's refusal at submit, and the verdict. At the verdict (`doneVerdict` in
suite-client.js) a finished job whose stamped `env.arch` (the box identity's
for a box job, the runner's for one with no box), through `dockerArchOf`, is
not the required one, or is missing, is undecided with code `arch-mismatch`
(`arch mismatch: asked <arch>, runner ran <arch|unstamped>`, plus the output
tail), never a pass or a red; a shadow result of that kind is a row skipped
as `arch-mismatch`, counted neither agree nor disagree. So an older runner
that accepts and runs the job still cannot decide it. With no requirement
the verdict is unchanged. Home follows the same rule: the home suite runs
natively, so home's architecture is the host's `process.arch` through
`dockerArchOf`. Under `fallback:home` a team whose home machine does not
match is treated as `fallback:hold` for an undecided verify — the same hold,
notice and retry sweep, the reason reading `the home machine is <arch>, the
team requires <arch>` where hold says `fallback:hold` — and a post-merge run
does not run here either, as under hold. Bare `[agent:team runner]` with the key and
`fallback:home` adds `home is <arch>: can decide` or `home is <arch>: cannot
decide, an undecided run is held`.

A box definition's hash covers only the definition text. Files the definition
downloads or bakes in at build time are not tracked, so when they change the
box keeps its hash and runners keep their image; the team must change the
definition to get a new one.

A suite the runner killed at its limit reads `the suite did not finish within
<n>ms (killed)` followed by `; last output: ` and its last three non-empty
stdout lines (control characters flattened, each cut to 200 characters,
joined with ` | `) and the stderr `run-tests: TIMEOUT after … in …` line when
there is one; it carries no totals. The hand's digest and the lead's hold
notice carry it whole.

Every non-pass end carries a reason, and where the job's output was read,
its last lines: any other `unknown` whose output was read (a box mismatch,
`<reason> on runner`, box options) gains the same `; last output: …` tail,
except a `box build on runner: …` line, which already quotes the build's
stderr. A run-budget end (`no result within …ms [run ]budget (cancelled)`)
of a job that had started reads its stdout once before the cancel, within
the output read's bound, and appends the tail; a failed read leaves the text
and the outcome as they were. A `no-summary` end row's `reason` is
`no "TOTALS: <n> pass, <n> fail, <n> tests" line (exit <code>); last: <last
non-empty line, cut to 160 characters>`. A red (`fail`) end keeps
`reason: null`: its failing test names are in the reply. The loop's own
timeout end row (`_runTicketSuite`) carries `reason`, the sentence the lead
is told, and its start row carries `team` (`CLODEX_SUITE_TEAM`). A hand run
routed to the runner carries the ticket of the seat's open assigned ticket,
or `null` for a seat with none.

The team popover shows the same setting under the merge-target row
(`team:runner`, `team:setRunner`): the peer, both modes and the shadow
agree/disagree counts render from team.json at once, and reachability reads
"checking" until `team:runnerReach` (the verb's reach probe) answers; an
answer for an older refresh, a later set or a closed popover is dropped. It
sets through `_handleTeamRunner`, so its refusals and warnings are the verb's
text; `hands` and `gate` are disabled until a peer is set, `gate` offers `off`,
`shadow` and `on`, and `setup`/`env` are shown as set in team.json, not edited.

`[agent:team runner gate:off|shadow|on]` (lead only, a peer must be set) sets the
gate mode; `gate:on` is refused while the team has no box definition
(`[agent:team box set]`), since only a container result can decide. Under `gate:shadow` every
`_runTicketSuite` call (verify, the verify re-measure, post-merge) snapshots the
tree it is about to measure, submits it to the runner as kind `verify` or
`post-merge` with the ticket id, and then runs the local suite exactly as with
`gate:off`. The local run stays the only authority: a snapshot not taken within 2 s (0.2 s measured on this repo), or a snapshot or submit
failure is logged and dropped, the loop never waits for the remote job, and the
pair is written to `logs/suite-compare.jsonl` (docs/tests.md) when both halves
are in. Two failing-test names count as the same test when they match once ANSI codes, a duration after a comma or semicolon inside parentheses, and an absolute path prefix of two or more segments before a `test/`, `tests/`, `__tests__/`, `spec/`, `src/`, `lib/` or `scripts/` file path are removed, unless that would make two names on one side equal; two packages' same-named test files failing one on each side are therefore taken as one test. The record keeps the raw names, and the tally applies the same rule to old rows. A post-merge job measures the merge commit in the root checkout. A
remote result for a job superseded by a newer tree of the same ticket and kind
is discarded and the stale job cancelled. The submit carries `shadow: true`, and a runner queues a shadow job behind every non-shadow job whatever its kind (hand jobs included, from any team); among shadow jobs the usual order holds (post-merge, verify, then submit order). A job queued for more than 30 minutes takes its turn in arrival order: it goes ahead of every job that arrived after it, whatever their kinds, and jobs past 30 minutes run in the order they arrived. This also lifts the rule that an extended lane job waits behind every ordinary job; a shadow job past 30 minutes only passes younger shadow jobs. The `#N in queue` position and the listing follow the same order, and no setting changes it. A shadow job already running is not interrupted, and `get testjobs` shows its kind as `verify (shadow)` or `post-merge (shadow)`. A runner too old to know the field ignores it and queues the job by kind.

Under `gate:on` the same `_runTicketSuite` calls (verify, its re-measure,
post-merge) submit the tree to the runner first, always as a container job
carrying the team's box definition, and wait for it; the home suite is not
spawned meanwhile. A would-be merge of the `candidate` and `review-first` lanes
submitted this way is written to the runner's ledger as kind `post-merge`, as is a
staging check; the kinds `candidate` and `staging-check` are written only for a run
on the asking machine. The box result decides only when it is attested: the runner
answered for the snapshot's tree hash, the stamped box definition hash equals
the team's, isolation is `container`, the outcome is `pass` or `fail`, and the
TOTALS counts are present with `tests > 0`. It then fills the same result object
a home run does, plus `decidedBy: 'box'`. Anything else falls back: the box job
is cancelled (the cancel call awaited, its failure logged and ignored), the
home suite runs exactly as under `gate:off`, and its result carries
`decidedBy: 'home'` and a `fallback` reason: `runner unreachable` (no client,
unknown peer, a detached pull runner, the runner unreachable or refusing the
token), `queue budget` (the job did not start within 5 min,
`BOX_DECIDE_QUEUE_MS`), `run budget` (the 111 min client budget, the runner's
kill, or no answer within that plus 2 min), `runner restart`, `tree mismatch`,
`definition mismatch` (also an isolation mismatch), `no share` (the runner lacks a requested share at its version, or the stamped shares differ from the ask), `no totals` (no TOTALS
line, or zero tests), `box build` (the runner's build of a missing image failed or was refused, or did not finish within the lead's 25 min build budget, `BUILD_BUDGET_MS`), `box options` (`box-args-failed`: the runner owner's box options kept `docker run` from starting the box) and `outcome unknown` (cancelled, refused, output
unavailable, snapshot or upload failure), plus `no box definition` when the
definition was cleared after the gate was set, and `runner gate off` when a merge test found the gate off just before it asked the runner, which carries no `fallbackCode`. Beside any other reason the result carries `fallbackCode` and `fallbackClass` (`transient`, `deterministic`, `budget` or `unknown`) from `FALLBACK_CODES` in suite-client.js; `box build` splits into `box-build-budget`, `box-build-failed` and `box-build-interrupted` (the runner reports the build cancelled or stopped). A box result that arrives after
the fallback began is ignored. Each run writes one compare row with
`decidedBy`, `fallback` and, on a fallback, `fallbackCode` (docs/tests.md); bare `[agent:team runner]` counts
them as `gate runs: N decided by the box, M fell back to home (<reason> <n>, …)`.
The loop's suite notices (verify red and green, post-merge failure, MERGED)
append `(box)` or `(home, box unavailable: <reason>)`.
Reading a finished job's output retries like a poll, until the run's deadline or 150 s after the job is done (`OUTPUT_READ_MS`), resuming from the last slice it got. If the output still cannot be read and the runner's own record carries `pass` or `fail` with consistent totals, the run keeps that verdict and those counts, marked `output: 'unavailable'` on the result, the ledger end row and the compare row, with no failing or slow names; the notice then says `the runner's output could not be read; the verdict and counts are the runner's own record`, and a red names the job id whose output stays on the runner for 24 h.
A verify red decided by the box stands when its re-measure is not decided by the box (a home fallback, a hold, or no run) unless the lead's home bypass ran it: the reject, the lead's progress row and `suiteProvenance.verify` carry the box run, the home run is not used and no `suiteRemeasured` is stamped, and the hand and lead read `re-measure did not decide on the box (<reason>); the first box result stands`.

A fallback run is announced: before the home suite starts, for verify, post-merge and the staging check alike, the lead gets one notice, `[ticket <id>] the runner did not decide the <verify|post-merge> suite (<reason>) at <time>, <n> min after the attempt began: <why>.`, naming the directory the suite now runs in, its limit in minutes and what follows; a post-merge run in the team root adds that nothing may be committed or merged there until the result arrives. While it runs, `[agent:task list]`, the tickets board and the `tickets` action of the `clodex-team` command add `suite at home` with the minutes beside the verify or merge state. The team popover shows only the verify state, so it adds it there alone. A re-measure that falls back is a second fallback with its own notice.

`[agent:team runner fallback:hold]` (needs gate:on, stored or in the same intent: "fallback:hold needs gate:on") changes what an undecided verify or post-merge run does; `fallback:home`, the default and what an absent key means, keeps the fallback above. It may ride with `gate:` or `hands:`; any other value is refused naming `home | hold`, and setting gate to off or shadow while it is hold resets it to home and says so. Bare `[agent:team runner]` shows `fallback hold` only when it is set. A hand-written invalid value loads as home with a warning; the rest of `testRunner` is kept. The setting is read when the box run ends undecided, not when it starts, so a change made while a run is on the runner applies to that run.
Under hold, a verify run whose box did not decide starts no home suite: the ticket is held at `verify: box` (`verifyHold` carries the reason and its why-text as evidence, plus `code` and `class` from `FALLBACK_CODES`), `suiteProvenance.verify` records `decidedBy: null` and `outcome: 'held'` with the fallback fields, no reviewer is spawned and the hand is not told anything. The lead gets one notice per hold, `[ticket <id> HELD] the box did not decide (<reason>): <why>. Not run on the home suite (fallback:hold).`, and a next line by class: transient says to retry once the runner is back, budget that the run or queue limit was hit, and deterministic and unknown that it will not clear by itself. The board shows the ticket as held. A box run that completes with failing tests is red, never a hold. A held run also writes a compare row (`decidedBy: null`, `held: true`, the fallback and its code), which the bare `[agent:team runner]` tally counts as `, K held (<reason> <n>, …)` after the home fallbacks and only when K > 0, and which is never read as a box decision, a home fallback or an agree/disagree row. `[agent:task list]` and the tickets board show the ticket as `held: box — <reason>`, read from `boxHoldReason`, which `_stampVerifyHold` sets from the hold's `code` and every drop of the stamp clears (a load drops one left without a hold); the box job id, when one was submitted, is kept as `suiteProvenance.verify.jobId`.
`[agent:task verify <id>]` (lead only, no body) clears a `verify: box` hold and re-enters the verify loop for the same commit, once per intent; on a ticket whose landed merge is held it re-runs the post-merge suite instead (see the merge hold above); any other ticket, including one whose verify is already running, is refused naming its state. A failing retry holds it again with a fresh notice. A new `task done` clears the hold as for any hold, a cancel drops it, a restart leaves it held, and `fallback:home` or gate off/shadow re-enters every ticket of the team held at `verify: box`, the reply naming how many; so does `[agent:team runner off]`, whose reply names them only when there are any, and those tickets then verify on the home suite. Each release records a `verify-release` ticket event with `by` (the seat, or `ticket-loop` for a setting change) and `cause`: `task-verify`, `fallback-home`, `gate-off`, `runner-off`, `task-done` or `auto-retry`.
A hold whose code has `retry: true` in `FALLBACK_CODES` (`runner-unreachable`, `runner-restart`, `box-build-interrupted` and `queue-budget`) is retried automatically; `run-budget`, `box-build-budget` and the other codes are not, and a decided result, red or green, ends the retry. A submit the runner refuses on an automatic attempt (`runner refused the job: …`, queue full, storage or any other refusal) also spends the attempt and backs off on the schedule; the refusal text is kept in `boxRetry.refused` and the hold's evidence. The ticket carries `boxRetry: { attempts, nextAt, lastEndedAt, inFlight, since }` (`since`: the first hold of the episode), plus `unconfirmed: { jobId, peer, wire }` when the cancel of the previous box job did not confirm, `notAdmitted: { reason, at }` and `told` (the reasons already logged this episode) when a due retry could not be admitted, and, while an attempt is in flight, `run: { state, since, runner, jobId, peer, wire, cancelAt }` with `state` `queued` or `running`. The watchdog sweep (`_boxRetrySweep`) claims every due hold (`now >= nextAt`), oldest hold first, as soon as the gate pick (`_pickPool`: live, has info, box ready or buildable for the team's definition, required shares present) picks a runner, however busy: the claimed attempt is submitted and queues on the runner in turn behind jobs already there, with no priority over them. A runner that is not attached, does not answer its info call or lacks the box or a share is not ready: nothing is claimed, the reason is stored in `notAdmitted` and logged once per episode per reason (`auto box retry <n>/6 for <id> not admitted: <reason>`), and the sweep tries again at its next tick. With `unconfirmed` set, the sweep first re-sends that cancel and submits only once the runner confirms it; until then `[agent:task list]` shows `waiting: box job <id> not confirmed cancelled`. At most one automatic attempt is in flight per ticket; the claim releases the hold (`verify-release`, `by: ticket-loop`, cause `auto-retry`) and marks `inFlight` in one write before the submit, so a second sweep or a `task verify` in the same tick starts no second run. An attempt's queue budget is the time left to the episode's deadline (`since` + 60 minutes), never less than the team's gate queue wait and never past the deadline plus one gate queue wait; a job still queued then is cancelled by its budget. Attempt n waits 1, 2, 4, 8, 15, 15 minutes (×0.8–1.2 jitter) after the previous run ended. The first hold's notice says the ticket retries by itself, queueing on the runner in turn, up to 6 times within 60 minutes; a retryable re-hold sends no new notice; a re-hold of another code drops `boxRetry` and sends that class's notice. After 6 attempts, or once 60 minutes have passed since the first hold (checked at each sweep and each re-hold, never cutting an attempt in flight), the ticket stays held and the lead gets one notice naming the reason, the attempts made, the total wait and `[agent:task verify <id>]`; it adds that the last attempt was still queued when it ran out, or why the retry was never admitted. `task verify`, a new `task done`, `fallback:home`, gate off, runner off, cancel, accept and reject drop `boxRetry`, and an attempt in flight that a reject, cancel, new commit, gate off or runner off supersedes is cancelled on the runner; a restart keeps it, and an attempt interrupted by a restart is resumed and counted once: a job the old process had submitted (`run.jobId`) is cancelled before the resumed attempt submits, and if that cancel does not confirm the attempt is spent as `runner-unreachable` with the job in `unconfirmed`. `[agent:task list]` shows `(auto retry <n>/6)` after the hold reason, n being the next attempt, with `, due, not admitted: <reason>` when a due retry was not admitted, and `(auto retry <n>/6 queued on <runner> for <age>)` or `… running on <runner> for <age>)` while an attempt is in flight. The stall alarm says the same three things instead of "nothing has moved": a due retry not admitted, with its reason and the deadline; a retry queued on the runner, with when it is cancelled; a retry running.
`[agent:task verify <id> home] <reason>` (lead only) sends one ticket held at `verify: box` through the home suite instead: a home verify does not run the tests only the box has; the reason is kept on the ticket. The reason is the body and is required (empty is refused, over 500 characters is refused, not truncated); any ticket not held at `verify: box`, including one on an automatic retry, is refused naming its state, and plain `task verify` is unchanged. The intent records `homeBypass: { by, reason, at, sha }`, `sha` being the branch head resolved the way verify resolves it (`rev-parse <branch>` in the team root), releases the hold with cause `home-bypass` (the held `suiteProvenance.verify` record stays so its fallback fields carry over), drops `boxRetry`, records a `home-bypass` ticket event and re-enters verify. The next verify run (never a post-merge one) deletes `homeBypass` before anything runs: if the branch is still at `sha` it skips the box and runs the home suite, otherwise the lead gets `ticket <id>: the home verify was authorised for <sha7> but the branch is at <sha7>; not used` and the run takes the normal gate path; the same line and path follow when the branch moved while the home suite ran, and that result is discarded. A red home run is rejected as any red verify, without a re-measure, so one authorisation is one home run. The run's `suiteProvenance.verify` has `decidedBy: 'home'`, the bypassed hold's `fallback`, `fallbackCode` and `fallbackClass`, and `bypass: { by, reason, at, sha }`; the reviewer-spawn notice and the MERGED notice say `(home, by <by>: <reason>)`, and its compare row carries `bypass: true`, counted in `[agent:team runner]` as `, <n> bypassed` apart from the home fallbacks. A new `task done`, reject, cancel, accept and any other release of a box hold remove `homeBypass`; a restart keeps it and the resumed verify consumes it.
A post-merge run, a re-verify of a held merge or a candidate-lane merge test that the runner did not decide for a code with `retry: true` is asked again by itself before any of the rules below apply, on a schedule of its own: up to 6 retries, 1, 2, 4, 15, 15 and 20 minutes apart (each ±20%), none started 75 minutes or more after the first undecided attempt ended, so slow attempts leave room for fewer. Time a due retry spends queued for its turn on the merge chain is not counted in those 75 minutes; time under a waiting restart and time the app was stopped is. The minutes in the give-up text (`asked again N times over M min`) leave that queued time out too. The last retry of a runner that refuses at once comes 46 to 68 minutes in, past the 45 minutes a relaunch can wait for its jobs. A submit the runner refuses for any reason on a retry counts as one too. The merge stays in progress: its hold stays `verifying` with its deadline moved on, nobody is escalated to, and the step text reads `merged: runner restarting, retry 2 of 6` (`accepted: …` in the candidate lane, where `[agent:task list]` shows the same words). The count is kept on the ticket as `mergeRetry: { attempts, of, since, askedAt, nextAt, code }` (`since` is moved on by the time spent queued, `askedAt` is when the runner was last asked), plus `asking` while the runner has the suite, `moved` once the trunk moved during a candidate wait, and `unconfirmed` for a job whose cancel did not confirm, which is cancelled before the runner is asked again. A decided result ends it, and so does turning the runner gate off, which goes on to the rules below. Each further run of a merge already under way reads the team settings again: with the gate off or the runner removed by then it runs here, with the current variables and link folders; a job already submitted is not cancelled. In the candidate lane a reject, cancel or respec ends it at once; in the post lane those verbs leave the landed merge to its suite, as they do during a run. The wait does not hold a restart of this host: while one is waiting the runner is not asked, and the next start resumes the wait with its count and without an escalation. An app that stops while a retry's suite runs leaves a `crash` hold like any other run cut short; its one automatic run goes on from the count. The wait does not hold the merge queue: other merges, staging checks and verifies on this node run meanwhile, and each retry takes its turn behind them and is asked when that turn comes, however long the queue was. When the 75 minutes have passed by then for another reason the runner is not asked again, and the escalation says when it was last asked. Every run of a merge, the second run after a red and the run before the merge included, uses the runner settings stored when it is asked for, `run:` among them. In the post lane the hold on the trunk stays in force the whole time, so another merge onto the same trunk waits as `trunk-held` and starts when this one settles. In the candidate lane nothing is held: when the turn comes and the trunk has moved, the merge is built again on the new tip with its retry count kept, and all such rebuilds of one merge use up one of its rebuilds together. Once a merge has spent its retries, later runs for it (the second run after a red, the run before the merge) ask the runner once each. A staging check is not retried.
A post-merge run the runner did not decide, once its retries are spent, falls back to the home suite unless one of these holds when the runner's attempt ends, checked in this order: a restart of this host is waiting (cause `restart`), the team is set to `fallback:hold`, this host has the wrong architecture, or the last full home run in that checkout to pass, fail or reach its kill limit was killed at the limit less than six hours ago after running at least 21 minutes (cause `runner-undecided` for these three). Then nothing runs here: the merge stays, its hold turns unverified, and the lead gets `merge: unverified` with that reason and the two verbs, `task verify` and `task unhold`. `task verify <id>` asks the runner again under the same rule; `task verify <id> home` runs here whatever the rule says, except that no verify starts while a restart waits. A hold with cause `restart` is verified again by itself at the next start; one whose restart was dropped waits for `task verify`. A staging check is not held by this rule. A green post-merge on home does not prove the runner-only tests pass.
A verify box job still in flight is cancelled on the runner once its ticket leaves that verify round (reject, respec, a new round's `task done`) or the gate is set off or the runner removed (`[agent:team runner off]`, or `[agent:team runner rm <member>]` for the jobs on that member); the run ends as superseded, with no home suite, hold, retry stamp or compare row, and the last two causes re-enter verify for the same round on the new settings. `runner rm <member>` also cancels this team's queued or running hand jobs on that member, whose hand reads `runner removed from the pool: resubmit`, and supersedes its verify shadow runs there; its reply names how many jobs it stopped. Post-merge box runs are never cancelled: `runner rm` leaves them to finish and says so.

While a restart waits on this host (the host hold, docs/peering.md § 2c), the host starts no new delegated suite run. A hand's routed `clodex-run-tests` (pool or named files alike) is answered at once, nothing measured: `not started, nothing measured: a restart is waiting on this host; you will be told when to run it again`. The seat is told once, from `reboot`, when the hold ends without a restart (the line says it was dropped or cancelled) or after the relaunch (it says the restart happened); the refused seats are kept in `suite-hold-notices.json` under the Clodex home, so the notice survives the restart. A gate:on verify is deferred, not failed: the ticket stays at verify with no hold stamp, no reviewer, no stall alarm and no lead notice, and its verify starts when the hold ends, or at boot through the orphaned-verify resume. A due automatic box retry waits for the hold's end the same way. A gate:shadow comparison is skipped and recorded as `skipped: 'host-hold'`, counted as skipped in the tally. A run already submitted but not yet started on the runner (packing or uploading, queued, or waiting for its box build) is withdrawn: its job is cancelled, its end row says it was not started and was withdrawn, it leaves the restart waiter's list of outbound runs, and its caller treats it as a refused start (the verify is deferred, the hand is answered held and told when to run again, the shadow comparison is skipped as `host-hold`). A run the runner reports started finishes, and so does one that finished before its cancel landed; none is resubmitted, repicked, rerouted or moved under the hold. When the hold ends without a restart, withdrawn work resumes through the same paths as refused work; there is no separate resume. Not fenced: a hand run routed local, a home-suite verify, and the post-merge suite of a merge that was already made, on the runner or on a team with no `gate:on` runner (its fallback to this host is held, see above).

A runner whose owner ticked "Build box images that teams ask for" builds a
missing image itself from the definition text the job carries (docs/peering.md,
**Building a missing image**). The lead sees the job in phase `build`: while it
is there the queue budget does not run, a separate 25 min build budget does,
and once the job leaves `build` the queue and run budgets start afresh; the gate's own outer guard adds the queue and build budgets for a team with a definition, so it does not cut a first build's run short, and a guard that fires while the job is still in `build` falls back with `box build`. A
failed or refused build reads as `unknown` (`box build on runner: <why>`) and
falls back with `box build`, never as a red suite. For a team with `box: true`, bare `[agent:team runner]`
asks each member about the team's definition and shows `box ready …`, `box
building: …`, `box can-build: …` or `box unavailable: …` per member.
A member that answers with a box that cannot take the definition (anything but
ready, building or can-build; probing and an unanswered info route change
nothing) is remembered per team in `runner-box.json` from that first sighting,
fed by this status reply and by the gate's pool picks (`_pickPool` from
`_shadowSubmit`, `_boxDecide` and `_boxRetrySweep`), and its line reads `box
unavailable since <date>: …`. A usable answer or a new definition ends the
episode. After 24 h (`RUNNER_UNUSABLE_NOTICE_MS`) the lead is told once per
episode, with the runner's reason and, where it implies one, the fix.

A runner can also be a node that dials this one (`wire: pull`, see
docs/peering.md §2e): it has granted this node `run` in its box offer and
claims suite calls from the suite desk instead of being called. `wire` is
`push` or `pull`, read as `push` when absent; any other value drops the whole
setting. `[agent:team runner <name>]` resolves the wire once, at set time, and
stores it: a configured peer row means `push`; otherwise a name the suite desk
has seen claim (attached now or earlier) means `pull`; a name that is both is
`push`; neither is refused ("not a known peer and no node by that name has
dialed in"). A pull runner serves `gate:shadow` comparisons, `gate:on` runs and
hand runs under the same `hands:` rules as a push runner; naming one as the first
runner of a team that has none starts it at `hands:off`. Bare `[agent:team runner]` shows the
wire, and for a pull runner `attached` (with the queue and environment line,
fetched through the desk) or `not attached (last claim <age> | never)`; the
popover's state line says the same. When a pull runner is not attached at
submit time, `_shadowSubmit` starts nothing and the compare log gets one row
`{at, team, kind, ticket, wire: 'pull', runner, skipped: 'detached', agree: null}`
with no `remote` half; the tally never counts it. A pull runner attached at
submit that detaches mid-job (the desk answered 503 "not attached" to one of
the run's calls, and the run ends `unknown`, including a `lease-expired` from a
runner that came back) writes the same row with `midJob: true` and the submitted `jobId` (null if no submit landed),
instead of a compare pair. A cancel the lead sends while the runner is detached
is lost; the runner's lease (`leaseMs`, 120 s without a poll) stops the job.

A team can name several runners. `testRunner.pool` is an optional list of
`{ peer, wire }` rows (`wire` optional, read as `push`) after the first member,
which stays `peer`/`wire`; at most 8 members in all, names unique, each name
checked as `peer` is. A malformed pool drops only `pool` (with a warning), never
the setting. `[agent:team runner add <peer>]` (lead only) resolves the wire with
the rule `[agent:team runner <peer>]` uses and refuses with its texts; adding the
first member or a pool member again is refused by name. `[agent:team runner rm
<peer>]` drops a pool row; removing the first member promotes the next pool row to
`peer`/`wire` and keeps the stored `hands`; removing the only runner is
refused and names `[agent:team runner off]`, which parks the whole setting.
`[agent:team runner <peer>]` still replaces the first member and leaves the pool
alone; naming a pool member there is refused. Bare `[agent:team runner]` on a pool
prints a head line, one line per member (name, wire, reach with its queue, and
`slots <in use>/<total> in use` from the runner's info, followed by `(a job running alone)`,
`(draining)`, `(fenced for a restart)` or `(maintenance pass)` when the info's
`slots.held` names why every slot reads as in use with fewer jobs running), then the tally; under
`gate:on` the tally adds `per runner: <name> <n> box, <m> home`.
A runner's slot count is set in Preferences or, on the runner node itself, with
`clodexctl patch testjobs --slots N` (an agent there: `[agent:ctl <ctx>] patch
testjobs --slots N`, where `<ctx>` names the node's own engine); a change waits
for the runner's running jobs to finish.

With more than one member, every gate submit (`_shadowSubmit`, `_boxDecide`, so
the verify, its re-measure and post-merge) asks `pickRunner` (suite-client.js):
among the members that are attached (pull) or online with the `suite`
capability (push), whose info route answers within the usual request timeout,
and, for a box job, whose info reports the box ready for the team's definition
hash (the lead passes the hash on the info call) — or, when no member is ready, one whose info says `building` that hash, then one that says `can-build` or `probing`, so a second member is not sent a duplicate build while one builds — one with a free slot
(`slots.total - slots.inUse`; a runner that reports no slots reads as one slot, in
use while a job runs; a fenced or draining runner reports every slot in use), then
the fewest slots in use, so an idle runner beats a busy one whatever their sizes,
then the one this node chose least recently (a never-chosen member first; the
time is kept in memory, so after a restart manifest order decides until each is
chosen), then the most free slots, then the shortest queue, then manifest order.
When no member has a free slot, the shortest queue, then the least recently
chosen, then manifest order decides. When
none qualifies the first member is used exactly as with no pool; with `arch:` set, the first member not excluded for architecture. A chosen member
is asked once, not waited on, until it accepts the job: if it answers unreachable,
not attached or refusing before that, the job is picked again once without it
(the first member when no other qualifies) and then waited on as usual. After the
runner accepted the job, a gate run (pooled or not) counts its runner lost when
every status poll, pack upload or commit for the job has answered unreachable (or, on the pull wire, the
desk's 503 "not attached" or an expired call) for 150 s in a row
(`LOST_AFTER_MS`; one answered poll resets the count). 150 s is above the runner's
2 min lease, so by then the runner has stopped a job nobody polls. On a loss the
run is rerouted once: `_runnerReroute` asks `pickRunner` among the other members
(never the lost one, no fall back to the first member); the lost job gets a
best-effort cancel, and the same snapshot, definition, shares and env go to the new
member under the next `<run id>-<attempt>` job id, waited on for what is left of the
original overall budget (the replacement's own queue, build and run budgets still apply inside it), never a fresh budget. The 150 s count starts when the first failed call was sent, so a commit that hangs for its 120 s request timeout is declared lost when the second failed call returns, about 255 s in. With no other member, or on a second loss,
the run ends `runner unreachable` (transient) at once, so a single-runner team falls
back or holds after 150 s rather than at the run budget. Nothing else reroutes: a
red result, `no-totals`, `tree-mismatch`, `definition-mismatch`, `no-share`, a run,
queue or build budget and `box-build-*` end the run as before, and `runner-restart`
keeps its one same-runner resubmit on each runner. Only the current job decides; while it runs, the
abandoned job is asked for (one `wait=0` poll at a time) and, when its runner
answers, discarded like any stale job: a live one is cancelled, a finished one is
recorded as `late-pass` or `late-fail` (exit code) and never used. A suite may
therefore execute twice when the lost runner was only partitioned, and must
tolerate that. The run result, its ledger row and its compare row carry
`attempts: [{runner, jobId, outcome}]` (the abandoned one `lost`, `late-pass` or
`late-fail`); the verify and MERGED notices say `(box, rerouted from <old> to
<new>)`, and a `late-fail` beside a deciding pass adds `runner <old> reported red
late for the abandoned attempt; <new> decided green`. None of this is persisted: a
source restart ends the run loop as before, no abandoned job is revived and no
reroute repeats. The held-ticket retry sweep does not reroute; its pick may choose
the lost member again once that member answers info. Compare rows of a pooled team carry `runner: <member>`, the member that
ran the job, and a superseded job's cancel goes to that member.

A runner answers a named info call (`definitionHash` and `rev`) from a per-hash cache of its Docker box state (`namedBoxes` in suite-runner.js; 30 s, 5 s for an `unavailable` state, 32 entries, one shared probe per name, dropped when the runner finishes or fails a build of that hash or prunes its image, and empty on every enable), with its free-space reading for `can-build` cached the same way; past the TTL it answers the last known state while one refresh runs. Only while the first probe of a name is still running after 2.5 s does it answer `probing` with the hash instead of making the source time out. Slots, pending and queue are always read live. A 5.208 source skips a `probing` member as `no box for this job`.

On a pool, a hand, verify or shadow job that its runner accepted but has not
started (state `queued`) re-asks the pick every 60 s (`MOVE_CHECK_MS`,
`_runnerMove`). When the pick now names another member that is idle — a free
slot, nothing pending or queued, the box ready for this job's definition (a
member that would have to build does not count) and, for an exclusive job,
honouring exclusive with nothing running — the job is cancelled on its member and,
only once that cancel is confirmed, submitted to the new one under the next
`<run id>-<attempt>` job id; a cancel that fails leaves it where it is. A job moves
at most twice, never once it started or while it is in `build`, and keeps its
original queue clock. If the new member refuses the submit, the job is resubmitted
once to the member it left and then ends as before. Post-merge jobs never move.
The run row carries `moved: [{from, to, at, considered}]`, and a hand digest says
`(runner <new>, moved <old> -> <new>)`.

Every pool pick's record (`pick` on the start row and the end row of
`~/.clodex/logs/suite-runs.jsonl`) keeps `chosen` and `skipped` as before and adds
`considered`: one entry per configured member (at most 8), chosen first, then the
answered members in rank order, then the rest in pool order. A move's own list is
on its `moved` entry; the original pick is never overwritten.

| field | value |
|---|---|
| `member` | the pool member's name |
| `state` | `chosen`, `ranked-lower`, `probing` (answered, box state not known yet), `no-answer`, `not-live`, `excluded` |
| `why` | `no-answer`: `timeout`, `refused` or `error`; `excluded`: `no-box` (no box and cannot build), `share-missing`, `failed` (left out of a re-pick after the job failed there), `arch` (its box is of another architecture than the team requires), `arch-unknown` (its box architecture is not known and the team requires one) |
| `load` | answered only: `runnerLoad`'s `{total, inUse, free, queue, pending}`, pending and sent jobs folded in |
| `tier`, `rank` | answered only: box tier and exclusive rank as ranked |
| `exclusive` | answered only: the runner's `honour` or `ignore`, `null` when it does not say |
| `lastChosenAt` | answered only: epoch ms when this node last chose the member, as ranked; absent for a member never chosen since the node started |

When a hand job waited more than 60 s for a slot, its digest adds
`(waited <t> on <member>; <best other member> <state>)`. Each ranked-lower
member, two at most and the rest counted as `+N more`, gets the comparison
that decided it against the chosen member, in `outranks` order: `exclusive
order`, `box not ready (building|must build)`, `full <inUse>/<total>, queue
<n>`, `busier <inUse>/<total>`, `fewer free <inUse>/<total>` (both open, equal
in use), `used more recently` (both rows stamped, this one later) or `equal
load`. A row without `load` keeps the bare
`ranked lower`. `clodexctl get testjobs
-o json` on the source node carries `picks`: the latest ledger row of each of
the last 20 jobs that has a pick or a named start row's `files`, which every later row of that job shows too (with `filesCut` when set).

A delegated run's end row carries five durations, each `null` when the run did
not get that far: the runner's `queueMs` (job created to started, so it includes
the time spent waiting for the pack), `setupMs` and `runMs`, and the submitter's
`uploadMs` (first pack chunk sent to commit acknowledged, resumed chunks
included; `null` when the runner already held the objects and no pack was sent)
and `fetchMs` (job seen done to both output streams read). It also carries
`packWaitMs`, the runner's job view field for created to committed, which covers
the pack build too and is the part of `queueMs` that was not queueing; `null`
from a runner that does not report it. No `otherMs` is recorded: `queueMs`
overlaps the upload, so the durations do not sum to the wall time. When
`uploadMs` or `fetchMs` is over 60 s, the same threshold as the wait note, the
reply note adds `(sending the tree took <t>; reading the result took <t>)`
naming only the long ones.

Reading it: bare `[agent:team runner]` also shows the gate mode and, for the
runner's current environment key (`envKey`, from its info route), how many
comparisons ran, how many agreed on the outcome and how many had the same counts
(`12 runs, outcome agreed 12, same counts 0`: the row's `outcomeAgree` and
`countsAgree`, docs/tests.md), the popover's state line saying the same, and the test names that failed on one side
only, with counts — e.g. `net binds (remote only, 2x)`. A new runner image
changes `envKey` and starts a new tally. A pair counts as agreeing when the
outcome, the three counts and the failing-name set match; the slow-gate names, recorded apart as `slow`, play no part; when a side failed but its runner printed no failure line Clodex recognises (docs/tests.md lists the shapes), the pair agrees on outcome and counts only and is recorded with `names: 'unknown'`; a remote `unknown`
counts as a disagreement, except one where the lead could not build or send the
tree (`client error: …`, `snapshot failed: …`, `pack of N bytes exceeds …`): that
pair is recorded with `skipped: 'not-sent'` and shown on the line as
`, N skipped (tree not sent)`, and only pairs where both sides measured (pass or
fail) contribute one-sided names. A name that fails remote-only on two
different trees is an incompatibility to fix; a single occurrence is a flake
candidate. Nothing is re-run on either side.

Five things here are deliberate simplifications, not gaps. `lead` and `reviewer` are reserved role keys
(team-manifest.js RESERVED_ROLE_KEYS): the dispatch and verdict protocol is keyed on them, so they cannot be renamed.
The cold reviewer is spawned by the loop, never by hand: a hand-spawned one has no tools cap and its verdict lands
nowhere. The board is keyed to the project, not the team: two teams on one root share one backlog, and a row's `team`
says who dispatches it. The hand cap counts ephemeral one-shot seats only; it is worker concurrency, not WIP — a
standing seat with ten tickets is one seat. A session belongs to at most one team's roster; a seat that serves two
teams is messaging, not matrix membership. The roster (`roster.json`) is the membership record; the root is where the
team works by default, and a seat keeps its row when it moves.

One team per root by default: `team create` refuses a root another team owns. `share-root:yes` on the head line (or
"Create a new team sharing this root with team <x>" in the New Session dialog) lets a second team share it, and the new `team.json` records
`sharedRoot: true`; it is refused while the board holds a row without `team`, which the owning team's board stamps on
its next reconcile while it is alone on the root. Every row carries its `team`: a lead dispatches only its own rows
(any other `task` verb on another team's row is refused naming that team's lead, and so is a hand's `task done`),
`task list` and `clodex-team tickets` show the caller's rows and end with `(+n rows of team <x>)`, and retire is
same-team; a row whose team no longer exists is the caller's. Both teams' merges queue on the one process-wide merge chain; each team's `trunk` may differ. A seat on
neither roster gets the labelled read-only board.

**Definition of done.** `done` in team.json picks how a ticket closes. `code` (the default) is the branch loop: commits on
the ticket branch, the suite, a cold review of the diff, and a merge into the trunk. `report` is for a team that produces
reports, not branches: on `task done` the loop writes the report text to `REPORT-<id>-r<round>.md` in the ticket's task
dir (or, with no `tasks/…` pointer in the spec, under the project's `tasks/<id>/`), hashes every file there into
`.artifact-r<round>.json`, and spawns a cold reviewer on that snapshot — no suite, no merge. The report text alone
qualifies as the artifact; an empty set holds the ticket at `verify: artifact`. A link, a file with a second hard link,
anything that is not a regular file and a file over 5 MB are not read: the snapshot and the reviewer's file list name
each one as refused, with its reason. An ACCEPT re-hashes the set: unchanged, the
ticket is accepted and a one-shot seat archived; changed under review, it is held at `verify: artifact` naming both
digests, and the hand's next `task done` re-reviews. The policy is pinned on each ticket when it is filed, so
`[agent:team done code|report]` (lead only; bare shows it) or `done:report` on `team create` affects only tickets filed
afterwards; `task list` marks report rows `[report]`. One ticket can differ from the team: `[agent:task add <role> done:report]`
files a report ticket on a `code` team and `done:code` a code ticket on a `report` team (position-free like `park`; refused
at filing with any other value, given twice, together with `staging`, or on a solo board). The mode survives reject, respec
and assign.

A report ticket on a `worktree` role gets its own branch and tree like a code ticket, by the token and by the team setting
alike; `spawn` and `standing` roles are unchanged. Such a tree must be clean at `task done`: 0 commits past the fork point,
nothing staged, no changed tracked file, no untracked file that is not ignored. The first unclean `done` goes back to the
hand as a rework round listing what was found (once per ticket); every later one escalates to the lead, held at
`verify: report tree`, as does a tree git cannot read. The tree is read again after an ACCEPT: clean, tree and branch are
removed with no merge; not clean, the ticket is held the same way. The loop never removes, resets or stashes anything in a
tree that is not clean. Give each report ticket its own task dir — another ticket's file landing in a
shared one during review reads as a change and holds the ACCEPT.

`[agent:team watchdog <ms>]` (lead only) sets the team's watchdog interval
(`watchdogMs`), held between 5 minutes and 7 days.

Before that interval the watchdog speaks to the seat once. A ticket seat that has been idle for `earlyWakeMs` (team.json, default 5 minutes, held between 1 minute and the watchdog interval; 0, or a value at or above that interval, turns it off; no verb sets it) with its ticket open and started gets one message from `ticket-watchdog`, after two further checks a minute apart that neither its transcript nor its CPU moves: `[ticket <id> idle] This seat has been idle for <M> minutes with ticket <id> open. …`, telling it to keep waiting if it waits for a command or a reply and otherwise to resume. It is never sent to the lead's own seat, for a ticket that is parked, held or in verify, or to a seat with a running exec run (a test run queued on a runner is one), a live monitor, mail that will start a turn or a write still pending (a plain passive entry does not count), an open draft, a permission dialog or a compact. It goes out at most once per ticket, rework round and seat, and a seat holding several open tickets gets no second one until it has had activity since the first; the ticket keeps `earlyWake` (`at`, `round`, `born`, and `answeredAt`, the seat's first activity after it) and one `early-wake` event. The lead is not told, and the wake and alarm below are timed as if it had not been sent.

A ticket whose seat stays quiet past the team's watchdog interval alarms the lead as `stalled: <who> quiet <age>` with the seat's evidence; a seat held by a permission dialog is reported instead as `waiting on a permission dialog since <age> — <message>`, saying where it is answered (the seat terminal, or the Requests list for a stream request, with the `[agent:permit …]` line when that request was relayed to the lead), and the operator inbox gets one note per dialog on a ticket seat (when the dm below reached the lead, the note is raised only if the dialog is still pending 3 minutes later; with no lead dm, or one refused or held, at once), and a note is closed as handled by the host when its dialog ends, with a `Closed:` line saying how; a stream seat's dialog also reaches the lead at once as one dm from `permission` carrying the request id and command, answerable with `[agent:permit <seat> <id> allow|deny]` (lead only); a pending call on a seat that is compacting or running a harness subagent is named as that class instead of `wedged mid-call, or a legitimately slow one`; a ticket parked by the hand cap past the interval alarms the lead once as `parked by the hand cap for <age>`. Each stall alarm, first or `STILL stalled (repeat N)`, carries the supersede key `ticket-stall.<id>`, so an undelivered earlier alarm for the same ticket is replaced by the newer one; alarms for other tickets and alarms already delivered are untouched.

Every escalation the loop sends the lead also writes one `escalated` event on the ticket, carrying the step it names (`merge: merge`, `review: spawn`, `spec-undelivered`, `review`, and so on) and nothing else; a merge failure or a verify hold still writes its own `merge-failed` or `verify-hold` event beside it. A stream ticket seat whose permission request is relayed to the lead writes `permission-hold` with the seat name on its ticket once, on its first pending request, and `permission-released` once its last pending request is answered, cancelled by the CLI, or dropped when the seat's CLI exits or starts again, its turn ends or its conversation resets. The Assistant reads these events (see `docs/operator-assistant.md`); the notice the lead receives is unchanged.

A seat or reviewer spawn the loop makes for a ticket (first dispatch, `task assign`, a rework replacement, the cold reviewer) that fails because the CLI did not resolve on PATH (`resolved=NOT FOUND on PATH` in the spawn error, as during a CLI self-update) is tried again up to 3 more times, 2 s, 5 s and 10 s apart, with the same seat name, branch and tree; any other spawn failure is not retried. A success after a retry logs `started on attempt <n>`; once the retries run out the existing failure path runs and its text adds `— <n> attempts made`.

When `tickets.json` cannot be read or parsed, the steps below do not take the ticket for one that is gone, closed or not current. The step does nothing, logs one line that names the file and the cause, and is tried once at each watchdog sweep (every minute) until the board reads. So a test-box run keeps running and its cancel waits; a verify starts again from its first check; a reviewer's verdict waits with its reviewer seat still running, and is then landed, or discarded as stale; an ACCEPT, a merge that was not published yet, a reviewer spawn and the next ticket of a seat that closed one wait, and a report ticket is not merged because its row could not be read. A displaced spec stays owed on its own 90 s timer. These waits are in memory: after a restart the loop takes up a verify and a waiting merge from the board row (at the first sweep that reads the board, when the start itself could not), and a verdict that was still waiting is lost, so its ticket stays at review until the stall alarm. The lead is told in place of a retry when the accept of a report ticket fails at a later read, with `[agent:task accept <id>]` as the way to finish. A finished seat is not archived, a team is not deleted and a staging branch is not changed while the board cannot be read.

`[agent:task retry <id>]` (lead only, no body) re-runs the step a ticket escalated at before any verdict for its round: `review: spawn` spawns the reviewer again on the recorded branch, head and diff, a verify hold whose check could not run (recovery `infra`) re-enters verify, and `review: rework-unchanged` re-enters verify and forces one review (next paragraph); after an ACCEPT in the `candidate` or `review-first` lane, `merge: trunk-moved`, `merge: root-suite`, `merge: trunk-red` and `merge: candidate-undecided` queue the merge again with no rebuild used, on the same ACCEPT, `merge: suite-in-flight` (a merge that gave up waiting for the test lock, in any lane) queues it again with its wait counted from zero, and `merge: staging-mismatch`, `merge: folder-…` and `merge: branch-…` (a row that did not match git or the team settings, in any lane) queue it again once the cause is gone; the loop then carries on by itself (verdict, merge, post-merge suite). Those escalation notices end with `To run this step again: [agent:task retry <id>]`. A branch head that moved since the review diff was written, or a round with no diff recorded, re-runs from verify instead, and the ack says so. It refuses a ticket that is not escalated, a step it does not cover (naming the verb that applies: `task verify` or `task unhold` for `merge: unverified`, `task accept`/`task reject` for a merge failure other than those, `task verify` for `verify: box`, the hold's own recovery for other verify holds), a branch or tree that is gone, and a ticket whose reviewer or verify is already running. It records a `retry` event (`by`, `step`, and `from: 'verify'` when it re-ran verify) and tears nothing down.

A close that follows a REWORK verdict and changes nothing starts no reviewer. For a code ticket nothing changed when the branch tip, the review base and the spec are those the verdict was given on; for a report ticket when the spec and the files of the task folder (paths and content, without the loop's own `REPORT-<id>-r<n>.md` copies) are, and, when the folder holds no file, the report text too. A rewritten report over unchanged work does not count as a change; an empty commit does, and still buys a review. The check runs where the reviewer would start, so a red suite still goes back to the hand first, and it never applies after a `task reject` by the lead or when the earlier round recorded no evidence (`reviewBase`, `specSha`, `artifactFiles`, `artifactSha`, `reportSha` on its `rounds` entry). The ticket is held at `review: rework-unchanged` with its verdict and round untouched, and the lead gets one notice with the standing must-fixes, the report and the commit or digest compared. Three verbs go on: `task reject` with words sends it back, `task cancel` ends it (the one held state it takes without a reject first), and `task retry` forces one review and records a `review-forced` event for that rework round. A hand that closes it again with a real change is reviewed as usual; with none, it is held again without a second notice.

The ticket watch is separate from that watchdog: `watchdogMs` measures how long a seat has been quiet, while `watchMs` (team.json, default 60 min) is wall-clock time since the step. On every `task start`, `task assign` and lead rework round (a reject or a follow-up reject), the loop drops any earlier watch it set for that ticket and arms one `for <id> in <N>m` reminder on the lead, stored with `by: 'ticket-loop'`, so a seat that stays busy without closing still reaches the lead. `task done` drops that watch and leaves the lead's own `for <id>` reminders alone; accept and cancel drop every reminder bound to the ticket. The watch is re-armed on every re-delivery of the work, the lead's or the loop's own (a review REWORK, a suite-red or slow-gate reopen). `doneReport` (team.json, `"ride"` or `"wake"`, default `"ride"`; no verb sets it, any other value is dropped with a warning) decides whether a hand's report rides to the lead's next turn when the review is the next step, or always wakes the lead.

The lead's team roster spells out the reachable actions for whatever roles exist,
so you do not have to teach it the vocabulary.
A ticket seat (hand, scout, reviewer) gets the two-line brief form instead: its own role and its lead, in both its SessionStart digest and its spawn message.
When a seat spawns or retires, the lead gets a one-line composition delta
(`[team <name>] seat <seat> spawned (role: <role>)`). Only seats the manifest can place (the lead, `<team>-<role>…`, or a roster row) raise it; a roleless seat in the root shows in the roster as `also live, no role` and is otherwise silent.

When a stream seat on the team fails three turns in a row, the lead gets one line, delivered as an urgent message: it starts a turn in an idle lead at once, also in one that has been idle for a long time with a cold cache, and a lead in a turn gets it queued:
`[team <name>] seat <seat>: 3 turns in a row failed, the first at <HH:MM>Z (<N> min ago). Error class: <class>, HTTP <status>. No action was taken.`
The class is one of `auth` (401, 403), `limit` (429), `invalid request` (400, 413, 422), `overloaded` (500 to 599) and `other`; `, HTTP <status>` is absent when the CLI gave no status. The error text itself is not in the line. It is a report, not a diagnosis: nothing was restarted, cleared or retried, and the next failures of the same streak send nothing more. When the failing seat is the lead, or the lead is not running, the same line goes to the operator's inbox instead. A lead that waits on a permission dialog gets the line as held mail for its next turn when it is a claude seat; for a codex, muse or clodent lead the line goes to the operator's inbox. A seat on no team raises neither. What counts as a failed turn and what ends the streak: docs/sessions.md, "Failed stream turns".

**A new conversation for a standing seat.** `[agent:team fresh <seat>]` (lead only, no body) stops a stream seat of the lead's own team and starts it again at once with a new conversation: the existing fresh restart, so the seat keeps its record (role, folder, template, env, protect list) and its old conversation stays on disk, no longer used. Nothing calls it but this line. Every check is made in one step directly before the stop, and a failed one changes nothing and is answered `team fresh: refused (<key>): <why>`. The first key that applies is given:

| Key | Refused because |
|---|---|
| `not-lead` | the sender does not lead a team |
| `is-lead` | the seat is the lead itself |
| `not-on-team` | the name is a peer's (`name@peer`), another team's, unknown or not running; the answer does not say which |
| `not-stream` | the seat runs in a terminal |
| `holds-ticket` | an open ticket is assigned to the seat, started or not, or the seat's record is pinned to a ticket that is not closed out; a board that cannot be read counts as a held ticket |
| `in-transition` | the seat is being started, stopped, cleared or compacted |
| `held` | it waits on a permission request |
| `in-turn` | it is in a turn |
| `exec-running` | an exec command it started still runs |
| `operator-input` | input the operator typed is queued for it, and a restart would drop that input |

A seat that holds a ticket is refused because its spec, its rework and its report belong to the conversation the ticket was handed to: `[agent:task assign <id> <role>]` gives the ticket to a new seat with the whole spec instead. Messages of other agents that wait for the seat are not lost: they go to the new conversation, and the reply counts them. Input typed while the old process is stopping is lost, as in any fresh restart. When the new process does not start, the reply says so and the seat's record stays, so it can be started again from the sidebar. Each request is one log line.

A ticket can also go to a seat on a connected peer: `task add name@peer`, or `task assign <id> name@peer`, while that peer is online with dm federation (a dm to an offline peer is held 10 min and then dropped, and a ticket must not be filed onto a hold). No seat is minted; the spec (with a `REMOTE:` line naming the board's host and the `task done tN@<board-host>` close form), respecs, rejections, cancellations and reassign notices ride the dm wire with its ref, held queue and outbox. The ticket stays on the lead's board and the lead closes it. The remote seat closes it with `[agent:task done tN@<board-host>] <report>`: the report crosses the dm wire as a task envelope, the board closes the ticket only when its recorded assignee equals `<sender>@<origin that dialed>`, and the board's answer comes back to the seat as `[agent:task]` text. A done to a board reachable only through a relay is refused on the seat's own host. When such a ticket is started (`task start`, `task add … start`; a backlog `task assign` dispatches without one), the remote assignee's tree is minted under `<root>/.clodex-wt/<branch>` with relative git pointers, so the team's sandbox box sees it through its bind mount of the root. The spec names the box path, and the board keeps the host path. The board's host must run git 2.48 or newer, the first release that reads relative worktree pointers: on an older host git (or one whose version cannot be read), the dispatch is refused before any tree or branch is minted, with a reply naming the version found and the one needed, and the ticket stays assigned and unstarted. A tree with absolute pointers would work on the host but not in the box, and the next mint's `git worktree prune` on the old git would delete a relativized tree's admin entry.

A remote-worked ticket runs the same verify, cold review, suite and merge on the board's host as a local one, since the host sees the box's commits in the in-root tree. Accept removes that tree and its branch (a dirty tree keeps both); the remote seat itself is standing and is not retired. Rejections carry the box-path `WORK IN:` line. The box's older git must never run `git worktree prune`, `git worktree add` or `git gc --prune` in the tree or the shared checkout: it lists the tree prunable and would delete its admin entry on both sides.

## `team-review` — a review outside a ticket

`[agent:team-review] <scope>` (lead only, scope required) spawns a cold seat on the
team's `reviewer` role, and its verdict comes back to the lead. It is attached to
no ticket, and is refused while a ticket is in the loop's verify step, because the
loop spawns its own reviewer there.

## Checklist for a new project

1. `Create Team…`, pointed at your project root.
2. Write `~/.clodex/teams/<name>/prompts/append/team-project.md`.
3. Decide about tests: add `scripts/run-tests.js` printing the `TOTALS:` line, or accept
   per-ticket escalation.
4. Optional: add exec defs for the commands your agents will reach for most,
   using `${TEAM_ROOT}` so they travel.
5. Start the lead seat and open a ticket. `[agent:spawn name:<name>-lead
   cwd:<root>]` with no `template:` boots it on the lead role's template, stock
   `clodex-team-lead` or the default kit's `lead` (`claude-opus-5-6[1m]`, every skill off, the team,
   monitor and run-tests execs granted, `spawn` on, privileged intents off); pass
   `template:`, edit that template (the lead row's **Open** button in the team
   editor) or set `roles.lead.template` in `team.json` by hand for another shape.

Steps 1 and 5 are the team. Steps 2–4 are the content — yours to decide, though
a lead granted the intents below can write step 2 for you.

An agent can do step 1 instead of you, if you granted it the privileged
`team-create` intent (Settings ▸ the seat's intent checklist — off by default):
`[agent:team create <name> root:<abs-path> [lead:<seat>]]` writes the same
manifest `Create Team…` does. The root must belong to no other team; its parent
folder must exist, and a missing last folder is created and made a git repo, so
check the spelling; the lead defaults to `<name>-lead` and names a seat that does not exist yet.
The manifest it writes is not an empty one: `lead`, `hand`, `scout`,
`page-scout` and `reviewer` are already in it, the hand per-ticket (`dispatch: worktree`). Give the intent a body — the kickstart brief,
closed by `[agent:end]` — and the brief is
saved as `prompts/append/team-project.md`, the stem the stock lead and hand
templates compose at boot: step 2 is then already done,
and a brief that cannot be saved leaves no team behind. With a brief the create
also spawns the lead itself, in the root, on the lead role's template (`lead` in
the default kit, `clodex-team-lead` in the clodex kit), needing no
`spawn` grant of its own, and tells it on its first turn whether the root is new
or one it is taking over; a lead name already in use is refused before anything is
written, and a spawn that fails leaves the team on disk with the retry command in
the reply. If that template is not installed the seat still boots, but bare —
the brief composes only through that template — and the reply says it was NOT
briefed rather than claiming otherwise. `mode:interview` on a create with a brief
says those words came from the operator rather than from a finished spec: the
same team and the same brief file, but the opener tells the lead the brief is a
starting point, and its first turn interviews the operator and rewrites
`team-project.md` with the answers before it files anything. `mode:kickstart` is
the default and is what an omitted `mode:` means; any other value is refused
before anything is written. After a BODYLESS create one step is still yours:
spawn the lead with its cwd at the root — after the create, never
before, because a seat resolves its team from its cwd at boot, and one spawned
first boots teamless and misses the roster message a team seat gets at boot. `role-add` is for roles that do
not exist yet; on one that already does it refuses.
`[agent:team set-lead <seat>]` re-points the lead afterwards, and only the current
lead may do it.

Step 2 is reachable from the lead too, so the whole path runs on intents — create,
spawn the lead, then the file verbs below and
`[agent:team role-add …]` for any role the stock three do not already cover:

- `[agent:team template-save <stem>]` + a JSON body writes
  `~/.clodex/teams/<name>/templates/<stem>.json` — the seat template a role's
  `template:` names.
- `[agent:team prompt-save system|append <stem>]` + a markdown body writes
  `prompts/system/<stem>.md` or `prompts/append/<stem>.md` — a role prompt, or
  the project knowledge of step 2.
- `[agent:team template-rm <stem>]` and `[agent:team prompt-rm system|append
  <stem>]` delete one. A template, or a `system` prompt, that a role in
  `team.json` still names is refused: the drawers have no such guard, because a
  person deleting one can see the roles popover and an agent cannot. An `append`
  stem is named by no role, so nothing guards it.

All four file verbs are lead-only, like every other `[agent:team …]` verb, and
write only inside the team's own directory. The library at `~/.clodex/library/` stays yours,
as do the `exec/` defs of step 4 — no intent writes either.

`[agent:team role-add <role>]` and `[agent:team role-set <role>]` take
`dispatch:standing|spawn|worktree` and `cwd:<rel>` beside `prompt:` and
`template:`, so the intent path reaches every field the roles popover edits —
`dispatch:worktree` is the one that makes a hand role mint a branch, tree and
seat per ticket, and without it an agent-built team can only ever add a standing
role. `cwd:` is relative to the team root, as everywhere else. `model:` derives
`templates/<role>.json` from the role's template (or `clodex-team-hand`) with that
`--model` and points the role at it — and since create and role-add already gave
the role the team's own copy, that base is normally the team's own file rather
than the library one, so a model change keeps whatever else was edited into it.
The aliases resolve to the 1M-context variants, and a bracketed id still cannot
be written in this kv (the arg list ends at the first `]`), so use the alias —
`opus`, `sonnet`, `haiku`, `fable`.

`account:` names a label from Accounts (the registry behind the quota chip), and
every seat the LOOP mints for that role — a ticket hand, a cold reviewer, a
one-shot `dispatch: spawn` seat — boots on that account's config dir. A seat a
lead spawns by name gets it too when the seat lands on a role of the spawner's
own team, through its name or the row the spawn writes; the role's account beats
a template env value for the same key, and a seat that lands on no role, or on
another team, gets nothing. It is a
role field rather than a template one because those seats are ephemeral: nobody
can open Edit Session on a reviewer that lives six minutes, and a template cannot
carry the key at all — template env is filtered to an allowlist that drops
`CLAUDE_CONFIG_DIR` on purpose, since one template is shared across teams and
must not redirect anyone's credentials. The label is checked against the registry
by every set-time door — the intent and the roles popover both — and
`account:default` clears the field. A label the registry no longer knows refuses
the spawn rather than quietly booting the seat on the subscription the role was
moved off, and a registry that cannot be READ says so in its own words instead of
reporting a deletion that may not have happened.

The shadow mode in Preferences ▸ Accounts looks at the seats the loop mints for a
role with NO account: a Claude ticket hand, a one-shot `dispatch: spawn` seat and a
reviewer. For each it records which login of the operator's pool the weekly meters
would have given, and starts the seat on its usual login all the same. It never
looks at a role with an `account:`, a template whose env names `CLAUDE_CONFIG_DIR`,
a seat of another CLI, a seat a lead spawns by name or a standing seat. A lead
cannot turn it on or change the pool. [sessions.md](sessions.md) has the setting and
the record.

`idle-clear:<minutes|off>` sets the role's `idleClear: {afterMs}` (the seat
setting in [sessions.md](sessions.md)). Every seat minted for the role — a
ticket hand, a cold reviewer, a by-name spawn that resolves to the role — gets
it on its record, over any `idleClear` its template carries; a role without one
leaves the template's alone. Changing the role's value also rewrites it on the
role's roster seats, live or saved, and `off` removes it from them. An invalid
value is refused by the intent and stores nothing from the popover, where the
field is a select (off, 15 min, 30 min, 1 h, 2 h; a stored value off that list
shows as "custom") that is disabled unless the role's template runs its seats
over a stream transport (`io: "stream"`), since only stream seats are cleared.

A standing (non-ephemeral) clodent stream seat whose idle clear is 10 minutes or less
gets `messageCacheTtl: "5m"` beside its `cacheTtl: "1h"` in the generated
settings file: a one-hour cache for the preamble, a five-minute one for
messages. The idle clear is read at every spawn from the seat's record, or for a
by-name spawn from the role (else the template) before the record has it, so a
restart, restore, reload, rename or move keeps it. Changing a role's idle clear
does not rewrite a running seat's settings; it takes effect at the seat's next
spawn. Extra args carrying `--message-cache-ttl` or their own `--settings` get
no key. The default never travels as a flag, since clodent before 0.8.1 exits
on an unknown option but ignores an unknown settings key.

`lead` and `reviewer` are operator-owned topology: every role verb refuses them
except a `role-set` carrying only `account:` (or, for the reviewer, `effort:`
and `account:`), so a team you meant to run solo still
carries a reviewer definition — harmless, and the roster renders it as not
addressable until a seat exists. Those are the only carve-outs: a patch naming
any other key still bounces, and so does an `account:` that rides in beside a
brief. `cwd:` names a
directory that must already exist under the root; Clodex never creates it.

The whole sequence is packaged as the **team-bootstrap** skill in the public
plugin library (`avirtual/clodex-plugins:team-bootstrap`, via Plugins ▸ Manage
Plugins… ▸ Install from GitHub…). Install it on the seat you talk to and tell that
seat you want a project that does X and need a team for it: it interviews you for
the name, the lead seat, the shape of the team, how tests run and what the project
is, then emits the create and the spawn and briefs the lead with the rest. It
needs the privileged `team-create` intent on that seat, and says so before it asks
you anything.
