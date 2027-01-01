# Session lifecycle

How a session comes to exist, observes its agent, dies, and comes back.
Companion to [architecture.md](architecture.md) (module map); see
[messaging.md](messaging.md) for what happens to the text a session emits,
and [telemetry.md](telemetry.md) for the proxy/ctx side-channels.

Reading guide for a change: **spawn/argv** → `SessionManager.create` +
argv-merge.js · **hooks** → cli-hooks.js · **transcript watching** →
jsonl-watcher.js / wire-intents.js · **exit/restore** → `ptyProc.onExit`,
`restartSession` (engine.js), `app:restore-sessions` · **persistence** →
stores.js · **workspaces** → workspaces store + `SessionManager.windows`.

## 1. Create

Renderer new-session dialog → `session:create` (ipc-handlers.js) →
`SessionManager.create()`. The IPC handler infers `workspaceId` from the
sender window and applies the global default tool-deny floor when the caller
didn't pass an explicit `disabledTools` (explicit `[]` wins). Strip level is
persisted separately after create — it's a proxy-side override, **not a spawn
arg** (which is why restart paths must re-assert it; kill drops the entry).

**One create per name at a time.** `create()` puts the name in `_creating` right
after its guard and reserved-name checks and drops it in the `finally`, for every
type, so a second `create()` of a name whose first is still awaiting (a stream
resume's `reapBeforeResume`, muse's proxy probe) is refused with `already exists`
instead of spawning a second process. Restore's `startedElsewhere` waits on the same set.

**Reserved seat names.** `isReservedSeatName` (pending-store.js) refuses
`.claims`, the legacy claim shapes, and — case-insensitively, since macOS and
Windows volumes fold case — `.claude`, `CLAUDE.md`, `CLAUDE.local.md` and `.mcp.json`: a seat's
messages folder is `<messages root>/<name>`, and those names are what the
Claude CLI reads as configuration inside the trusted messages root. Every
creation path refuses them with `reservedSeatError`'s text before writing
anything: `create`, `rename` (to), `[agent:spawn]` (`_validateSeatName`),
`team:create`, the peer API's `POST /api/sessions` and `createSession`, and
seat-import `begin`/`commit`; `clodexctl create` relays the server's refusal.
The renderer's `nameFieldState` holds a second copy of the list
(`test/reserved-cli-config-names.test.js` fails when they differ). A persisted
seat that already carries one of those names still restores (`create`
lets a persisted record through), renames away, and is served by the
per-session peer routes; `.claims` stays refused everywhere.

**Names that differ only in case.** A seat's folders are keyed by its name,
and macOS and Windows volumes fold case, so `Alice` beside `alice` shares one
`sessions/<seat>/` and deleting either erases the other's memory and messages.
`nameConflict` (session-manager.js) is the one check: given the live names and
the saved records it returns the holder of a name — an exact match first, else
one that differs only in case — in that holder's own spelling, and
`caseConflictError` is the one refusal sentence. Every path that mints a NEW
name runs it: `create` on every call with `mint` true (the ticket loop's seat
and reviewer mints, `[agent:spawn]`, deploy-fix, the peer front door — see
`test/create-mint-census.test.js`), `spawnFromParams`, `[agent:spawn]`
(`_validateSeatName`) and `rename` (to). The loop mints write a stub record
under the new name before `create`, so the check drops the name's own record
and is keyed on `mint`, not on the record's absence; with `mint` false `create`
runs it only for a name not yet in persistence, so a restore, unarchive, restart
or move is never refused, and two records that already differ only in case both
restore (`test/session-manager.test.js`). A case-only rename of a seat's own
name is refused like a same-name rename.

`create()` builds argv per type:

- **claude** — `mergeClaudeSystemPrompt` (argv-merge.js) merges the append
  channel in order: the per-seat IPC prompt (`buildIpcPrompt(intents)`) →
  library append bodies → legacy inline →
  any user-passed append flags; the blob is written to
  `run/<name>/append-prompt.md` and rides `--append-system-prompt-file`
  (SETTLED: the IPC protocol always travels this channel;
  `CLODEX_DISABLE_IPC_PROMPT=1` in the session env leaves it out). A library system
  prompt is pointed at directly via `--system-prompt-file`, never merged. The
  CLI keeps the text of that file from the conversation's first launch, so a
  resume after an edit stages the difference as a prompt update, once, through
  the same `delta.md` as an append-prompt change. A seat with no record (first
  launched before the record existed) is told nothing: its record is made from
  the present file, and a change it already missed cannot be known. What is
  measured and what is not: docs/notes/ipc-prompt-cache.md, `systemGap`.
  Wire registration happens BEFORE the pty spawn (`_ensureWire`); failure
  falls back silently to the jsonl path. `setupClaudeHook` →
  `--settings run/<name>/hook.json`; `--add-dir` for the messages dir and, under the seat layout, for the
  seat's own resolved `sessions/<name>/messages`;
  TWO `--plugin-dir`s, each a session-only scaffold under its own root — the
  agent library (`agent-plugins/`, manifest `clodex-agents`) and the injected
  skills (`skill-plugins/`, manifest `clodex-skills`). The manifest names must
  stay distinct: two dirs sharing one collide silently, last wins. Agents moved
  off `--agents` (t403) to keep the definitions out of `ps`; the cost is that
  the CLI namespaces them, so a library agent dispatches ONLY as
  `clodex-agents:<name>` (the built-ins are `clodex-locate` and
  `clodex-redproof`) — there is no bare-name alias — and the plugin loader
  ignores `permissionMode`/`initialPrompt`/`hooks`/`mcpServers` (a spawn warns
  when an enabled agent sets one). A user-passed `--plugin-dir` stands the
  skills scaffold down but NOT the agents, which it cannot express;
  `--resume <id>` (+`--fork-session`) when resuming.
  The agent/skill enabled set is UNIONED at spawn with any `sessions:`-scoped
  library items assigned to this session (`scope-util.unionEnabled`) —
  assignment is intent, computed each spawn and NEVER written back to the
  persisted record.
  Before the spawn, once the argv is final, `preseedClaudeOnboarding` merges
  into the seat's config dir `.claude.json` (`$CLAUDE_CONFIG_DIR`, else home)
  the onboarding flags and `hasTrustDialogAccepted` for the seat cwd and for
  every `--add-dir` in the argv (raw path and realpath), so a seat never sits
  at the wizard, the "trust this folder?" prompt or the added-directory trust
  question inside a PTY nobody is watching. Marking these trusted is sound
  because the cwd was chosen either by the operator in the dialog or by a seat
  holding the gateable spawn intent, and the added dirs by the same actor that
  built the argv — the same trust the prompt asks for.
  The read-edit-rename runs inside the Claude CLI's own config lock
  (`withClaudeConfigLock`: a `<file>.lock` directory, waited for up to about
  2 s, stale after 10 s), so a running CLI cannot save over the seeded entry;
  a lock not taken in time logs once and seeds without it, followed by the
  re-read and retry. Account mint and Re-sync write an account's
  `.claude.json` under the same lock.
- **codex** — `mergeCodexInstructions` merges system + the per-seat IPC prompt
  (`buildIpcPrompt(intents)`) + appends
  into `run/<name>/instructions.md` (`model_instructions_file`); shared
  `codex-session-hook.sh` routed by `WB_WRAP_NAME`; resume/fork is a
  *subcommand* placed after top-level flags (clap). Proxy rides
  `openai_base_url`. Selected skills arrive as a `# Clodex skills` catalog
  appended to the merged instructions, above the team block.
- **clodent** — spawn → hook → link. The claude arm with `clodent` as the
  binary: the same argv (Claude-shape `--settings` from `setupClaudeHook`
  carrying the tool, shell and subagent denies and the `protectCredentials`
  sandbox block, `--add-dir` for the messages dirs, the system
  and append prompt files, `--resume`/`--fork-session`), minus the Claude
  Code parts: no `--plugin-dir` (clodent ignores it), onboarding preseed, spill or MCP config
  (clodent ≥ 0.6.0 does get `run/<name>/mcp-tools.json`; below it a stale
  one is unlinked), and the prompt is regenerated every spawn, never frozen
  (`refreshPrompt` stays Claude-only). Effort goes as `--effort` (the
  adapter's `effort.apply: 'flag'`), not into the settings file. clodent
  0.3.0 enforces `permissions.deny`/`ask` and applies the `sandbox` block as
  deny rules (README "Hosting clodent"), so the credential sandbox and the
  denies are permission rules and a Bash path guard, not an OS sandbox.
  The seat editor's tool toggles offer the list `clodent --list-tools` prints
  (`createClodentTools` in clodent-tools.js; `CLODENT_TOOLS` when the
  installed clodent predates 0.9.1 or its answer fails validation)
  and land as `permissions.deny` rules; its skill toggles pick which library
  and plugin skills `deliverSkills('clodent', …)` writes as SKILL.md files,
  listed as a `# Clodex skills` catalog (the codex shape) appended to
  `append-prompt.md` — a disabled skill is left out of the catalog.
  The read-only cap is `--permission-mode plan` (`--read-only` is
  recognised as the same cap); bypass is `--dangerously-skip-permissions`
  (`--yolo` recognised). The SessionStart hook links
  `run/<name>/transcript.jsonl` to `$CLODENT_HOME/projects/<slug>/<sid>.jsonl`
  (`~/.clodent` when unset; `_claudeTranscriptPath`). A clodent seat registers with the wire
  and the external proxy like claude, but its intents stay on the
  JsonlWatcher (`intentSource` flips to `'wire'` only for claude).
  `caps.claudeHooks` / `runsClaudeHooks(type)` gate the hook settings and
  cleanup, the agent-plugin cleanup, the intent channel, the
  ctx/attn/delivered tail, the 2004h replay and inject gate, the memory
  digest and the pending count and drains beside claude, and passive and ride parks (`_deliverPassive`,
  `_deliverRide`), the busy/typing park, the fire-time divert and operator flush (see messaging.md, "Draft and busy protections by seat type"); the hold-time park, `_parkBehindQueue` and account moves stay Claude-only. A clodent permission ask
  (`notification_type: "permission_prompt"`) classifies as `permission`; it
  is answered in the terminal (`seatPermission` answers stream seats only).
  A team role naming an `account` on a clodent template boots the seat with
  `CLODENT_HOME` set to that account's dir. The operator keys a clodent account by pasting an API
  key on an `api` account in Preferences ▸ Accounts: Clodex writes it as
  `env.ANTHROPIC_API_KEY` into that account's own `settings.json` (0600) and
  nowhere else — never into a seat env, a log or the wire, and no IPC returns
  it (`accounts.setApiKey`). A key set in the seat env instead reaches the child
  env, which same-UID processes can read with `ps eww`. A credential-sandboxed
  seat of any type is read-denied `settings.json` in `~/.clodent` and in the
  seat's or the app's `CLODENT_HOME`, and write-denied those dirs.
- **muse** — spawn → registry → link. Before the spawn, `bootstrapSeatConfig`
  (seat-config.js) rebuilds `run/<name>/xdg` as an overlay of `~/.config` (or
  the seat's `XDG_CONFIG_HOME`) and the seat's env gets `XDG_CONFIG_HOME` pointed
  at it; the Clodex prompt — `You are the clodex agent named '<name>'.`, then
  `mergeInstructionBodies` (system + IPC + appends + inline), the skills catalog,
  the team block — is written to `<xdg>/muse/AGENTS.md`, which Muse loads as its
  USER-scope rules file. Nothing is written into the repo. A fresh seat spawns
  `muse … --trust-workspace --provider meta [--base-url <proxy>/agent/<id>/meta]`
  at once — no mint turn, no `--session-id` (interactive `muse` takes none), and
  `sessionId: null` in its record — and a poller (250 ms, 60 s deadline, both
  `unref`'d) reads Muse's runtime registry by pty pid; once that record's
  `session.jsonl` exists, `run/<name>/transcript.jsonl` is symlinked to it and
  the transcript watcher's retarget sets `sessionId`. Interactive Muse writes
  both at boot with nothing typed (measured, Muse Code 1.3.0: `session.jsonl`
  ~0.25 s after spawn, the registry record ~0.1 s later), so the link lands
  within about half a second. A restore resumes the persisted id — the link is
  written before the spawn and argv ends `resume <sid>` — and a seat killed
  before its id landed has `sessionId: null`, so it restores as a fresh seat.
  `fork` is a warning (Muse has none). `--base-url` rides only when wirescope's
  probe reports `capabilities.muse`; otherwise the seat talks to Meta directly
  and `warnings` says so. The same poller repoints the link when the registry
  id differs from the seat's, and a deadline miss is one warning, never a throw
  (the PTY is already live). Before warning, a fresh seat's deadline falls back
  to the newest `session.jsonl` written after its spawn that no other live Muse
  seat links (`oldestMuseTranscript`), so a data home Muse refuses to register
  under still gets its transcript scanned; a restore's miss is one info line,
  its link already stands. Caveats: Muse's rules preamble
  says PROJECT rules win over user rules on conflict, so a repo `AGENTS.md`
  outranks the protocol prompt; the file is regenerated on every `create()`
  like Codex's — no freeze, no delta, `refreshPrompt` stays Claude-only.
  `kill()` drops `run/<name>/` (`cleanupMuseSeat`) like every other kind, and the
  name is reserved for the whole async `create()` (proxy probe included), as every
  type's is, so a second `create()` of it in that window is refused rather than rebuilding the overlay.

**Skill delivery is per provider (skill-delivery.js, t747).** One
provider-keyed module owns both halves: `deliver(provider, name, records)`
returns `{ args, instructions }` or null, `cleanup(provider, name)` reaps the
seat dir on teardown, `providers()` is the list with an adapter. The claude
adapter is the `--plugin-dir` scaffold described above. The codex adapter
materializes each SKILL.md under the seat's own `skill-plugins/<name>/skills/`
and lists name, description and absolute path in the instructions — Codex
0.153.4 has no per-process skill root to point at (`-c skills.config` only
re-toggles skills it already knows, `<cwd>/.agents/skills` writes into the
user's repo and leaks between seats sharing a cwd, and a private `CODEX_HOME`
needs auth.json copied), so an instruction-layer catalog read on demand is the
delivery. A third CLI is one more adapter entry, not another spawn block.
Records are `[{ name, content }]`: library skills for claude (its plugin
bundles ride their own `--plugin-dir` each), library plus `bundle:skill`
records for codex, which has no plugin dir to ride.
- **bash** — `$SHELL` with extraArgs verbatim; no hooks, no transport,
  private (invisible to `[agent:who]`, not DM-able — but peer-visible for
  attach/control).

**Scoped env vars (env-scopes.js).** The PTY's environment is built by
`mergeSessionEnv` (pure leaf) with precedence `process.env < global <
workspace < session < node-local override file`, then the app-owned keys
(`TERM`, and `WB_WRAP_NAME` for codex) are applied last so they always win.
`process.env` is pre-scrubbed of inherited CLAUDE_* markers at startup; the
merge does NOT re-scrub, so scope-set CLAUDE_* values are deliberate config
and survive. Global + per-workspace scopes live in `<userData>/env-scopes.json`
(`0600`); a value marked `secret` is write-only — the `envScopes:get` IPC
returns `{ key, secret:true, hasValue:true }`, never the bytes, so a secret
never reaches the renderer, a log, an ack, or an error string. `CLODEX_REMOTE_TOKEN`
is deny-listed in every scope (the wire gate must not be clobberable through the
surface it gates), as are `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_ENVIRONMENT_KIND` and
`CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` (they would route `ANTHROPIC_BASE_URL` around the tee); keys must match `[A-Za-z_][A-Za-z0-9_]*` and values carry no
newlines. The per-session map is passed to `create()` and persisted flat on the
sessions.json entry so `--resume` respawns identically. A box operator's
`<userData>/env-override.env` (env-file format, read at spawn) has the final say.
The base is `withoutHostCredentials(process.env)`: the variables in `HOST_CREDENTIAL_KEYS` (the
node's own web, peer-wire and suite tokens and the switches that lift those gates) never reach a
seat, a terminal tab, an exec command or a home suite run from the host environment, but an env scope
that names one deliberately still wins for its seats, except `CLODEX_REMOTE_TOKEN` and `CLODEX_SUITE_TOKEN`, which stay deny-listed.
On a headless node those tokens and `CLAUDE_CODE_OAUTH_TOKEN` are not in `process.env` at all: `takeNodeSecrets`
(node-secrets.js) removes them at start, and `withSeatLogin` adds the Claude login back for seats, terminal tabs
and the voice engine. An exec command, a suite run, a plugin or git no longer sees it.
With no scope vars set anywhere the merge reduces to `{ ...base, TERM }`
plus what Clodex always sets (`CLODEX_HOME`, `CLODEX_SEAT_WORK`, `FORCE_HYPERLINK`, a UTF-8 charset
fill). `CLODEX_SEAT_WORK` is the folder whose `<project>/tasks/` the ticket loop reads a seat's files from: the
work root where it is apart from the data folder, and the data folder's `projects` folder inside a box (a container made
from the published image, with no `CLODEX_WORK_ROOT`). `CLODEX_WORK_ROOT`, the operator's override of the work root, never
reaches a seat. Where the work root is apart the host makes it (the last path part only) at start, and again at a later
re-check, such as the one before a ticket starts on a local seat, if it is missing. GUI: Preferences ▸
Environment variables (global/workspace editor) + a per-session section in the
New Session dialog; over the wire, `clodexctl create session --env KEY=VALUE`. The
per-session env is also EDITABLE after create via the Edit Session dialog's
Environment variables section (T46b): the textarea prefills from the entry's
persisted env, an empty box clears it, and the change rides the existing
args-edit path (`session:setArgs` → `applySessionArgs` → `resolveSessionArgsPatch`
sanitizes the map + the deny-list bites server-side → `persistence.setEnv`).
Session env is never rendered or returned over the peer wire (values may be creds
and there's no secret masking): a remote Edit-Session view omits the section and the
wire strips `env` on read. It DOES travel, values included, on an explicit Move to
Peer, whose confirm lists the key names. It applies at the next spawn; ticking "Restart session
now" applies it immediately (`applySessionArgs` threads the edited env into the
respawn's `create()`).
Clodex SHIPS a set of default vars for wrapped seats in `resources/env-defaults.json`
(`{ KEY: { value, note } }`), seeded into the GLOBAL scope at `initStores` — once per
key ever, recorded on a `seeded` list in `env-scopes.json`. They are ordinary global
entries afterwards, so precedence is unchanged and the operator may edit or delete
them: a deleted default stays deleted across launches (the key is on the `seeded`
list, so the seeder does not write it again), and "Restore shipped defaults" in
Preferences ▸ Env clears the shipped keys off that list so the seeder brings back the
absent ones while leaving edited values alone. `CLAUDE_STREAM_IDLE_TIMEOUT_MS` moved
here from a baked constant in session-manager.js (t676), so it now sits ABOVE
`process.env` rather than below it, and a seat spawned through create()'s
scope-store-unreachable degrade path does not carry it.

**Accounts (accounts.js).** A registered Claude subscription is a label plus the
`CLAUDE_CONFIG_DIR` a seat on it spawns with. The registry is
`~/.clodex/accounts.json` (`0600`, `{ accounts: [{ label, email, configDir, plan,
addedAt }] }`); labels match `[a-z0-9][a-z0-9-]{0,31}` and are unique. The
`default` account is IMPLICIT — label `default`, configDir `~/.claude`, never
written to the file, always first in `list()` — so an unconfigured seat is the
absence of the var, not a stored row. Adding an account with no `configDir`
MINTS one at `~/.clodex/accounts/<label>/`: mode 0700, a fresh minimal
`.claude.json` (`hasCompletedOnboarding`, the theme from `~/.claude.json`, and
`projects` = the default account's FOLDER-TRUST answers alone — never a copy of
the real 700KB file), symlinks for `projects`,
`plugins`, `skills`, `agents` and `commands` into `~/.claude` so transcripts and
the roster are shared, and a copy of `settings.json` (re-copied on demand by
`accounts:resync`). A mint and a Re-sync carry exactly two things: `settings.json`
and the `hasTrustDialogAccepted` / `hasClaudeMdExternalIncludesApproved` flags of
every folder the default account trusts — never `allowedTools`, since permissions
are each account's own — so a seat moved to the account does not re-ask "do you
trust this folder". Re-sync merges them into the account's own `projects` rather
than replacing it (its session stats and permissions survive) and reports
`trusted: <count>`; a Move does the same merge for the target account before it
restarts a single seat. Minting is idempotent, so the login a dir accumulates
survives; `accounts:remove` drops the registry row and never the dir, and
`accounts:update` changes a row's plan and e-mail only.
Selection is per SEAT through the ordinary session env, so a move is an env edit
plus a restart: `accounts:move-by-model` does that in bulk for every live claude
seat whose EFFECTIVE model selects the given model (`fable` matches any
`claude-fable-*` id and back), one at a time and awaited, skipping — with a
literal reason — a seat that is not claude, is on another model, is already on
that account, or is MID-TURN. Effective means the `--model` flag when there is
one, else the seat's own `ANTHROPIC_MODEL`, else the `model` key of the seat's
CURRENT config dir's
`settings.json` (read once per dir per sweep), so a seat carrying only
`--dangerously-skip-permissions` is selected by the model it actually runs
rather than skipped as model-less; a seat with neither says so in its reason.
Every `session:list` row carries `account`, read
off the persisted entry's env (a dir outside the registry shows as its basename,
so a hand-typed `~/sub-2` still reads `sub-2`), and a claude row also carries
`model` — that same effective model, `null` on a non-claude row — and `effort`, the level the seat was spawned with, `null` when none was set. `create()` refuses to spawn when
the merged env names a `CLAUDE_CONFIG_DIR` that is not a directory — the CLI
would otherwise mint an empty config there and loop on onboarding silently. The
`accounts:*` handlers register under `enableAccounts`, and both hosts set it, so
a window attached to a remote node manages that node's accounts. An API key is
accepted only over a local or encrypted connection (`secureTransportOfSender`).
A headless node whose web GUI is reached through an encrypted tunnel it cannot
see (a container behind ssh) sets `CLODEX_WEB_TRUSTED_TRANSPORT=1` to count every
web connection as encrypted; it vouches for the wire only, never for the caller.
Session env and exec grants are not carried over the peer wire, as product policy, not as
protection against a caller who already has a shell through `session:create`.

Above those rows Preferences ▸ Accounts lists each SUBSCRIPTION once
(`renderer/lib/subscription-rows.js`): readings of one org id are one row, with
every registered label in it, its weekly meters, when each resets, the age of the
newest reading and the live Claude seats of this workspace on it. A family week
that another of its labels read later is shown from that reading, with its own
age. A window past
its reset is unknown and shows no number; an account with no reading says so. A
row with no account, no seat and only unknown windows is not listed once the
seat list has been read. The
grouping is done on the host by `groupLabelsByOrg` (quota-groups.js), so no org id
reaches a page. A node's web page shows the same rows, and only a connection that
passed the token gate gets them. The list chooses nothing and moves no seat.

**Shadow mode for the login of ticket seats (account-shadow.js).** Above that list
is a select, Off or Shadow, and each registered account without an API key has a
tick "in the pool". They are one ui setting, `accountAuto: { mode, pool }`, off
and empty by default. Only the operator writes it, through `settings:set`:
`isOperator` (ipc-handlers.js) must answer true, which is the desktop app or a
node's web page whose connection may write to terminals. From any other caller the
key is taken out of the patch, as `suiteRunner` and `boxOffer` are from every
caller. A mode other than `off` and `shadow` refuses the whole patch, and a pool
label that is not registered or has an API key is dropped, named with its reason in
`accountAutoDropped`. No intent, exec command, clodexctl verb, peer or phone route
sets it.

In shadow, each ticket seat (see [teams.md](teams.md)) gets one line in
`~/.clodex/account-shadow.jsonl` (`0600`, the newest 2,000 lines): the login the
seat got, the one `chooseAccount` would have picked, why, and each candidate's
weekly numbers (none for a candidate that is `refused` or unknown). When the seat
ends a second line says whether either login was refused meanwhile
and how much of each is used, or `unknown`. A line holds labels and reason words,
never an id, an e-mail or a path. `accounts:list` returns the setting
and the counts to an operator's page only. The seat starts exactly as it would
with the mode off. While the accounts registry cannot be read, a write that
carries a pool is refused and a mint's line says `error`. A seat whose record
carries the exited stamp holds no place among the would-picks.

The UI half (t812) adds no state of its own — the env TEXT stays the single
source. Preferences ▸ Accounts lists every row from `accounts:list` with its
email, plan, config dir and live-seat count, plus **Log in** (every row),
and **Move**, **Re-sync settings** and **Remove** on registered rows only; the
default row has none of the latter three, because it is implicit, it is the
source Re-sync copies FROM, and there is no registry row to drop. **Edit**, on
registered rows only, changes an account's plan and e-mail in place. **Log in**
spawns a `bash` seat named `login-<label>` in that account's config dir
(`~/.claude` for the default row) carrying only that
account's `CLAUDE_CONFIG_DIR`, then sends `claude /login` through the
inject-queue like `openInstallSession` does — which is why `create()`'s
missing-dir guard is claude-only: refusing that bash spawn would make an
unminted dir unfixable from the UI. **Move** takes its model from a select of
the `model` on live claude `session:list` rows plus the four aliases, and reports
`moved N · skipped: name (reason), …` behind a confirm, since every matching
seat restarts. Each restart kills the PTY, which drops the sidebar row, so the
sweep pushes a `reattach` context-action per MOVED seat exactly as every other
main-side restart does — skipped seats get none, their rows never having gone.
A seat whose restart fails gets a `respawnFailed` context-action instead, which draws its failed row.
Both session dialogs carry an Account `<select>` above the env textarea that
reads and writes `CLAUDE_CONFIG_DIR` in that box and
nothing else (`renderer/lib/account-select.js`): picking `default` REMOVES the
line, an unregistered dir shows as `custom` and selecting `custom` is a no-op,
and typing in the textarea moves the select. A sidebar row shows a
`.session-account` chip only when its label is not `default`, so the common
sidebar is unchanged; every path that rebuilds a row after a restart snapshots
the label off the old row first (`accountOfRow`), since nothing in a rebuild
re-derives it — except the args-save path, which recomputes it from the env it
is writing, because that dialog is one of the two places that can CHANGE it.

**Library scoping (skills + agents).** The `~/.clodex/{skills,agents}/*.md`
libraries stay FLAT; two OPTIONAL frontmatter keys scope a file:
`workspace: <name>` (visible only in that workspace — matched on its DISPLAY
name) and `sessions: a, b` (personal — visible only to the named sessions,
globally-unique). Neither key = GLOBAL (every pre-scope file unchanged, zero
migration); both = union. The scope only affects the OFFER surfaces (the
Skills/Agents popovers + the Edit Session agents catalog filter via
`library.listFor(ctx)` — `scope-util.visibleTo`); the library DRAWER still
lists everything. `workspace:` scope only offers; `sessions:` scope also
AUTO-INCLUDES its files at spawn (union above, never persisted — the scoped
checklists render those rows checked+disabled `· auto` and `reconcilePartial-
Selection` keeps Save from dropping out-of-scope selections or persisting the
auto ones). Renaming a workspace rewrites matching `workspace:` lines across
both libraries in the same motion (`renameWorkspaceScope`), so scoped files
don't orphan. Nothing is ever written into a project's `.claude/`.

Agent sessions then get their transport: `run/<name>/agent.sock` Unix socket +
`run/<name>/agent.json` registry entry (agent-transport.js). A stale
registry entry from a dead pid is force-cleaned; a live one throws
"already running elsewhere". `persistence.upsert` records everything needed
to respawn the session later (bash included — restored as a fresh shell).

## 2. Hook generation (cli-hooks.js)

**Per-agent runtime dir.** Everything one agent generates lives under
`~/.clodex/run/<name>/` with UNSUFFIXED names (`hook.sh`, `hook.json`,
`transcript.jsonl`, `agent.json`, `agent.sock`, `statusline.sh`, `attn.jsonl`,
`acks`, `pending.sh`, `ctx`, `ctxwarn`, `append-prompt.md`, `bash-console/`,
… — the keys of
`KINDS` in `clodex-paths.js`).
`clodex-paths.js` (`pathFor` / `runDirFor`) is the single source of that
grammar; every mint site routes through it, and cleanup drops the whole
`run/<name>/` dir. SHARED state stays at the `~/.clodex` root and never moves:
`pending/<name>/` (parked DMs — only the drain SCRIPT relocates,
its body still targets the shared dir), `agents/`, `skills/`, `library/`,
`skill-plugins/<name>/`, `clodex.log`, `wire-shadow.jsonl`, and the one shared
`codex-session-hook.sh`. Two generated scripts resolve the name at runtime and
so mirror the grammar in bash (the Codex hook's `run/$NAME/…` paths; the
statusline is JS-interpolated and uses `pathFor` directly) — the byte-pinned
`cli-hooks.test.js` enforces the mirror. Upgrading from the old flat `{name}-*`
layout triggers a one-time, marker-gated (`run/.migrated`), name-driven sweep at
launch (legacy-sweep.js) that deletes only exact `{knownName}{knownSuffix}`
files — shared files can't be misattributed — plus a log-only orphan pass.

### protectCredentials (Claude-seat credential hardening)

A team template's `protectCredentials` (array of paths, e.g. `["~/.ssh",
"~/.aws", "~/.kube", "~/.config/gh", "~/.docker"]`) makes the seat's
`--settings` file turn on Claude Code's Bash sandbox (`credential-sandbox.js`,
written by `setupClaudeHook`). Absent or null, the settings file is unchanged.
An empty list still applies the always-included paths. An entry must start
with `/` or `~/`; anything else is dropped.

- **Own temp folder.** The CLI gives every sandboxed shell of one user the same
  temp folder, whatever `TMPDIR` the `claude` process carries. The SessionStart
  script creates `/tmp/clodex-<uid>-<data root hash>/<seat>` (0700) and appends
  `export TMPDIR=` to `$CLAUDE_ENV_FILE`; a folder owned by another user is
  refused. `removeSeat` and `forgetSeatFiles` delete it with the seat, a rename
  deletes the old name's folder, and a seat whose record is gone when its
  process exits (`kill()`) loses it then, except a worktree seat under
  `destroy()`, whose folder goes only when its tree does.
  `sweepReviewerGraveyard` deletes it beside each record it drops. At app start `sweepSeatTmp`, run by
  `migrateSeatLayout`, deletes the folders under this data root's parent that
  no session record names, and nothing when it reads no record at all; that
  covers the spawn-failure rollbacks.
- **Read confinement.** `sandbox.filesystem.denyRead` and
  `sandbox.credentials.files` (mode `deny`) list the template's paths plus
  Clodex's own token files, always: `<data>/cli/contexts.json` (and
  `~/.clodex/cli/contexts.json`, the path clodexctl reads, when the data dir is
  elsewhere), `<data>/teams/*/sandbox.json`, `<data>/boxes`. Listing `~/.aws`
  also unsets `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and
  `AWS_SESSION_TOKEN` for every sandboxed command; `~/.config/gh` unsets
  `GITHUB_TOKEN` and `GH_TOKEN`. Every seat's resolved MCP file
  (`<data>/run/*/mcp.json` and its seat-layout twin
  `<data>/sessions/*/run/mcp.json`) is read-denied too, and each `${NAME}` the
  seat's applied MCP selection references is unset like the AWS names.
  Each seat's `seat.json` mirror (with the writer's `.seat.json.tmp.*` copy),
  its `client-token` file, each minted account's `.credentials.json` under
  `<data>/accounts`, and the default login's `~/.claude/.credentials.json` and
  `~/.claude.json` are read-denied as well. So is each account's
  `settings.json` under `<data>/accounts` (with the writer's
  `settings.json.tmp`): an API-key account's key lives in its `env`.
  Account dirs registered outside `<data>/accounts` are not covered, for
  either file.
  The app data dir's (`<userData>`) `remote.env`, `ui-settings.json` (peer
  tokens), `env-scopes.json` and `sessions.json` (each with its `.bak` and
  `.corrupt-*` copies, via a `*` suffix), `wire-hold-entries.json`,
  `env-override.env` and each box's `sandbox*/auth.env`, `sandbox*/box.env` and
  `sandbox*/tokens/*` are read-denied as well,
  with the writers' temp copies: `.ui-settings.json*`, `.env-scopes.json*`,
  `.sessions.json*`, `.wire-hold-entries.json.tmp.*` and `remote.env.tmp`. So is
  the record of a background-started node, `.node-record.json`, with its temp
  copy `..node-record.json.tmp.*`.
  So are a node's token folders (`<userData>/tokens` and
  `~/.config/clodex/tokens`), its service drop-in folder
  `~/.config/systemd/user/clodex.service.d`, `/run/clodex-tokens`, and the temp
  copies `sandbox*/auth.env.tmp` and `<data>/teams/*/.sandbox.json.tmp.*`; a
  token file at a `*_TOKEN_FILE` path you choose yourself is covered only when
  the template lists it. So is
  the message store there, `dm-store.sqlite` with its `-wal`, `-shm` and
  `-journal` files; a seat reads its own dms with `[agent:dms with …]`.
- **A narrow write deny.** Writes are otherwise open (`allowWrite: ["/"]`; the
  sandbox's default would confine them to the cwd). `denyWrite` covers config
  that an unsandboxed process runs later: the template's own paths (a
  credential dir's config can name a command, e.g. `credential_process`),
  `~/.claude`, `~/.claude.json`, the shell rc and login files (`.zlogin`,
  `.zlogout`, `.profile`, `.bash_login` among them), `~/.config/fish`,
  `~/.codex` and `$CODEX_HOME` when set, the cwd's `.codex` and `.claude`,
  `~/.gitconfig`, `~/.config/git`, `~/Library/LaunchAgents`, `~/.ssh`,
  `/Applications/Clodex.app`, and the entries of the Clodex data dir. Where the
  seat work folder is apart from the data dir (docs/teams.md, "Where a seat's task
  files are"), the data dir itself is listed too, so the measured macOS sandbox
  denies direct write access to all of it, names made later included: by the
  seat's shell, by its Edit and Write tools, and by an exec command whose
  definition has `runsSeatCode`. The seat can still read a task folder from before
  the move and can no longer write it; its task files go in the work folder, which
  stays writable except the name `.lock` in it, listed so that the folder cannot be
  renamed or removed. The hold on the work folder protects where the work folder is,
  not what is in it and not one seat from another. The rules begin at a seat's next
  launch, and an app restart relaunches every seat; while a seat runs, its
  shell and its Edit and Write tools keep the rules they were launched with; an exec
  command that runs seat code gets the host's current rules at its next run.
  A protected seat whose own working folder lies inside the data dir cannot write
  there. The loop therefore refuses a ticket of a role with a non-empty protect list
  when the seat it is about to make would work there, at start, at assign and when it
  replaces a seat for rework, before anything is made: the reason is `cwd-in-data`, or
  `cwd-unreadable` when a folder on the way cannot be resolved for another cause than
  that it does not exist. A seat that is given no ticket starts, and the log gets one
  line with its name and the same reason when its settings are written. On a Linux host
  the list is as it was before, so the data folder's `projects` stays writable there.
  Where the work folder is not apart,
  `<data>/projects` stays writable too, because the task files are there (in a box that
  holds for the `Edit(…)` rules, the only ones written). There the entries are read when
  the settings file is written, so an entry created later is not covered until
  the seat respawns; `<data>/plugins` and `<data>/operator-clients.json` are
  listed even when absent. Each symlink in `<data>/plugins` also write-denies the
  folder it points to, resolved when the settings file is written, so a guarded
  seat cannot edit the source of a registered plugin; one linked later is not
  covered until the seat respawns. The seat's own `run/<name>` is denied too: it holds the hook
  scripts the CLI runs outside the sandbox. The whole `<userData>` dir is
  write-denied (unless it contains the data dir), so a seat cannot plant variables in `env-override.env`, which
  is merged into every later spawn's env. In the cwd's repository, `config`,
  `config.worktree`, `commondir`, `hooks` and `info/attributes` are denied in the
  tree's own git folder and in the common one, and so is a `.git` that is a file or
  a link. `clodex/` in the common git folder, where Clodex keeps its merge holds and
  merge candidates, is denied too, listed even when absent; the rest of the git
  folder stays writable, because a commit in a worktree writes there.
- **Network.** No domain allowlist. Under bypass permissions the sandbox
  proxy lets every host through; in other modes a new host prompts. The one
  `network` entry is `allowUnixSockets` for the seat's own `intent.sock`, so
  `clodex-send` keeps working.
- **File tools.** Read, Edit and Write run outside the sandbox, so every read
  path also gets `Read(…)` and `Edit(…)` deny rules and every write path an
  `Edit(…)` rule, merged into `permissions.deny`.
- **Retries.** `allowUnsandboxedCommands` is false and no `permissions.ask`
  rule is written, so a command the sandbox refuses fails and cannot be retried
  outside it. A retry would raise a permission dialog even under bypass
  permissions, and an unattended seat holds every dm until the operator answers
  it. The seat reports which restriction it hit; the operator widens the
  template's list or runs the command in a terminal.
- **Boxes.** Inside a sandbox box (`CLODEX_IN_SANDBOX=1`) no `sandbox` block is
  written: Linux boxes have no bubblewrap and the container is the perimeter.
  The Read/Edit deny rules stay.
- **Opting a path out.** The operator removes a path from the template's list,
  e.g. `~/.aws` for a hand that runs terraform.
- **Exec children.** The app starts exec children outside this sandbox. An exec
  def with `runsSeatCode: true` (the stock `clodex-monitor` and
  `clodex-run-tests`) gets the seat's file rules handed down for the code the
  seat supplies — the monitor `command`, the measured tree's test runner and
  `scripts/clodex-run-tests.js` — as a `sandbox-exec` profile built from the
  same `buildCredentialSandbox` result (`exec-seat-wrap.js`, env
  `CLODEX_SEAT_WRAP`), which also closes the data dir and holds
  the folders above protected paths and the read-protected paths themselves in place,
  and refuses mounts (docs/exec-tools.md); the same denied variables, `CLODEX_CLIENT_TOKEN` and
  `CLODEX_AGENT_CRED` are unset for that code. Only the file and env rules are
  handed down — no network or unix-socket limit, so an `SSH_AUTH_SOCK` the
  watcher fills in reaches a monitor command. The app-owned launcher and
  watcher stay outside it: they write under `<data>/monitors` and read the
  watcher's `.cred`, which the seat is denied. Where no `sandbox` block is
  written (inside a box) or off macOS (Linux, no bubblewrap wrapper is built)
  the child gets no wrapper, and a `clodex-run-tests` run routed to the team's
  test runner is unwrapped on the runner. A def without the declaration
  (deploy and ctl commands need the operator's credentials) runs as before,
  as does an edited or team copy of a stock def that lacks it. See
  `docs/exec-tools.md`.

This is Claude-seat credential hardening, not a laptop security boundary.
Codex and bash seats are outside it. A seat with open network and readable
project data can still exfiltrate what it reads.

#### What was measured

- Measured on macOS with Claude Code CLI 2.1.358, in December 2026.
- In the CLI's default permission mode, with a subscription login: the seat's
  shell (Bash tool), its Write and Edit tools, and a child under the exec
  wrapper. Every write into the data folder was refused, and so was creating the
  work root's hold name; reads and the work folder's own writes went through.
- In the mode protected seats are launched in
  (`--dangerously-skip-permissions`): the real CLI, driven by fixed local test
  responses and a made-up key in place of a model and a login. Bash, Write, Edit
  and Read gave the same result on every row as in default mode. So did writing
  the seat's own `.claude/settings.json` and `.claude/settings.local.json` in its
  checkout (refused), and a shell call that asks to run outside the sandbox
  (still refused).
- The shell profile of a running protected seat was read from the process list:
  it has the same general rule and the same closing deny lines, in the same
  order, as the measured ones. That was read, not tried.
- Not measured: a real login in the seats' mode; what a project's own settings
  file can change in a folder the CLI trusts; tools other than these four, and
  calls made through a subagent; an interactive seat (the measurement used
  `claude -p`); a Linux host.
- Known limits. A hook that is installed in the project before a seat starts runs
  outside these rules and can write the data folder: hooks and settings that are
  present before launch are trusted code. The board viewer follows a link at
  `projects/<key>/tasks/<id>` in the data folder when it reads a ticket's
  verdict and merge files; a sandboxed seat cannot make that link, a writer
  outside the sandbox can.
- A newer CLI version is not covered until it is measured again. No test in this
  repo repeats the measurement.

The measurement is kept as a record in `resources/sandbox-measurement.json`: platform and architecture, the CLI's version and the sha256 of its executable, the launch mode, a hash of the measuring code, a fingerprint of what a measured seat was started with, each row's result, and the list of what was not measured. `node scripts/sandbox-verify.js check` compares the record with this checkout and the installed CLI and prints `sandbox measurement: matches (…)` or `sandbox measurement: not verified (<reasons>)`, followed, when a valid record exists, by what was measured and when. The reasons are `no-record`, `bad-record`, `marked-unverified`, `platform`, `no-executable`, `executable`, `harness`, `launch-failed` and `launch`. `matches` says that this machine's CLI executable, the measuring code and the launch description are the ones the record was measured with. It does not say the measurement was repeated on this machine. The record's measured content changes only when a maintainer runs the measurement and the candidate it writes is committed through review; a run never writes the tracked file. A release that goes out without a matching measurement adds the key `unverifiedSince` to the record, which the check reports as `marked-unverified`. The running app makes the part of this comparison it can: the team check shows, for each role whose template has a protect list and runs the Claude CLI, whether platform, architecture and the executable of the `claude` on the host's PATH are the measured ones. It cannot see the measuring code or the launch description; a release holds those.

### Seat directory

One seat's durable state has ONE home, `~/.clodex/sessions/<seat>/`
(`seatDirFor` / `SEAT_KINDS`), holding `messages/ notices/ promptcache/ memory/
spill/ monitors/ run/` (`spill/` also holds `handoffs/`, a team lead's kept
handoff bodies). For the 6 durable kinds that dir is the real one and
each old spelling (`~/.clodex/{messages,notices,promptcache,spill,monitors}/<seat>`,
`library/memory/<seat>`) becomes a SYMLINK into it, because byte-pinned hook
bodies and every transcript carry the old spelling. `run` goes the OTHER way:
`run/<seat>` stays the real dir and `sessions/<seat>/run` is the link into it,
because a sandbox box mounts `~/.clodex/run` as a tmpfs — the only fs under the
box's `~/.clodex` that can host `agent.sock` (the rest is a virtiofs bind, where
a socket fails `listen ENOTSUP`). Every reader over a shared parent dir is
link-aware. `seat-layout.js` migrates existing seats at launch, gated by a
PER-KIND record in `sessions/.migrated` (`{"kinds":{"<kind>":"<iso>"}}`) — a
kind runs over all known names once and is then stamped, so a kind added later
still migrates on a box that already launched. `run/<seat>` is deleted rather
than moved (stale residue) and re-minted as a real dir at spawn with the
seat-home link beside it; `ensureSeatLink` also flips a `run/<seat>` that an
earlier release minted as a link into the home.

`pending/<seat>` is deliberately NOT a seat kind and never moves: it is a
transient delivery queue with two rename-claiming drainers, one of them a
byte-pinned bash hook body, and a move-to-peer drains it rather than carrying
it. See `docs/notes/seat-layout.md`.

Rename moves that ONE dir (`renameSeat`): `sessions/<old>` → `sessions/<new>`,
then every legacy spelling of the old name is unlinked and re-minted at the new
one pointing into `sessions/<new>/<kind>` — the only shape the link-aware readers
accept. A kind still held as a REAL dir (an unmigrated seat) is moved as a dir
instead, with no link. `run/` is deleted rather than carried, at both the old
spelling and inside the moved home, and re-minted at the next spawn. Rename
REFUSES up front if the new name already owns `sessions/<new>`, any legacy
spelling of it, or `pending/<new>` — that check is `lstat`-based, so a dangling
link is a refusal and not a half-rename. Delete Session… (`removeSeat`) removes
`sessions/<seat>` and every legacy spelling, symlink or real dir: it is the one
true delete. `pending/<seat>` is exempt from `removeSeat`: rename moves it
separately, and Delete (`destroy`), Delete Workspace… (`purgeWorkspace`) and the
✕ forget (`session:forget`) each remove it with `_dropPendingDir` and drop the
seat's held injects. `_cleanup` alone (kill, restart) never removes it.

`sessions/<seat>/seat.json` is a snapshot of the seat's `sessions.json` record minus its `env` (the per-seat secrets),
rewritten whenever that record is written under a name (`persistence._save`'s
touched-name argument, which every upsert and name-keyed setter passes) and once
more at the end of a rename. It is read by nothing: it is there for inspection
and for a move to carry.

`persistence.get` and `persistence.records` answer from an in-memory map of
`sessions.json`, not from a parse per call. `_save` drops the map, and each
lookup stats the file first, so an edit made outside the app is picked up.
`get` returns a private copy; `records()` stats once and returns a lookup over
deep-frozen records, for a caller that resolves many seats in one synchronous
run (`setSeatLookup`'s `batch` in engine.js). `list` and `listForWorkspace`
still parse the file on every call.

Right-click a session ▸ "Reveal Seat Folder in Finder" (desktop only) opens `sessions/<seat>/`.
Agents only, and disabled when the seat has no home dir yet.

Of the 7, only `run/` is minted for a BRAND-NEW seat (the real `run/<seat>` plus
its `sessions/<seat>/run` link) — the other 6 stay at their old spelling until
each first-use site calls `ensureSeatLink`. A seat absent from
`persistence.list()` when its kind was stamped is never migrated and
`ensureSeatLink` will not adopt its real dir afterwards (`run` excepted: a real
`run/<seat>` is the target and is adopted), so a mixed tree is
still the expected steady state and a reader of one seat's dir must not assume
otherwise.

Per Claude session: `run/<name>/hook.sh` (SessionStart — atomically repoints the
`run/<name>/transcript.jsonl` symlink; emits the memory digest only for
conversations being born), `run/<name>/hook.json` (the `--settings` payload:
statusline, hooks, `ANTHROPIC_BASE_URL` routing — wire base wins over proxy
base —, `permissions.deny` from denyBuiltins ∪ disabledTools, `skillOverrides`
for disabled skills — a `"*"` entry in `disabledSkills` is the sentinel for
"every skill this box knows" and a `"!name"` entry exempts one from that sweep,
both expanded against the live catalog at spawn (injected skills excepted) while
the persisted entry keeps them raw so a restart re-expands; "Clodex optimized"
stores exactly that shape, which is how a skill the CLI announces only after the
dialog closed is still denied), plus the attention/statusline/acks/pending/ctxwarn scripts
and the two Bash-console ones — `bash-console.sh` (PostToolUse/PostToolUseFailure,
the settled record) and `bash-live.sh` (PreToolUse, the in-flight observer) —
plus `bash-guard.sh` (PreToolUse, after the observer: denies a whole-tree
`git add`/`git commit -a` on a seat marked `CLODEX_TICKET`, no-ops everywhere else)
(see [messaging.md](messaging.md) §7 for the drain semantics).

Codex gets the shared SessionStart script, handed to it on the command line as
`-c hooks.SessionStart=[…]` (fresh start, resume and stream alike), so nothing is
written into the seat's cwd. Codex keys hook trust by the hook's source: a
session-flag hook has one cwd-independent key, so one acceptance per `CODEX_HOME`
covers every folder; the acceptance stays a person's act (no
`--dangerously-bypass-hook-trust`). A PTY seat also starts with
`-c check_for_update_on_startup=false`, since a spec typed into the update prompt
can pick "Update now". A `.codex/hooks.json` an older build wrote is still
cleaned on exit and by `reconcileCodexHooks`: removed only while it holds our
bytes, the user's backup restored.

`cleanupClaudeHook`/`cleanupCodexHook` unlink everything on exit.
**Generated bytes are test-pinned** — the templates are byte-sensitive
(a 2-space re-indent once broke every heredoc terminator).

## 3. Observing the agent (two mutually exclusive paths)

- **wire** (Claude, wire-registered): turns arrive from the in-process wire
  tee; a `TranscriptSentinel` keeps only the transcript-side jobs (symlink
  identity → `onSessionId`, compact rendezvous, recovery replay). No
  steady-state jsonl parsing.
- **jsonl** (Codex, wire-failed Claude): `JsonlWatcher` polls the
  `run/<name>/transcript.jsonl` symlink every `POLL_INTERVAL` (250ms). On target change it
  reopens and **starts at EOF** — replaying history would re-fire past
  intents. It buffers assistant text by requestId and flushes on a new
  requestId / non-assistant entry / `TURN_COMPLETE_TIMEOUT` (1s) silence.
  `/clear` = new transcript + new sessionId; `/compact` = same transcript,
  same id, plus an `isCompactSummary` entry (→ compact-continuation firing;
  for Muse, a `context.compact.manual.outcome` record with `terminal_outcome: compacted`).
  Codex has written its replies in two shapes across builds and `transcript.js`
  reads both: the older `event_msg` `agent_message`/`user_message`, and the
  current `response_item` `{type:'message', role:'assistant'|'user'}` whose
  `content` blocks carry the text. Current builds write only the second, and
  repeat each reply as an `event_msg` `item_completed` `AgentMessage` — read
  deliberately as nothing, since the twin would deliver every intent twice.

Callbacks: `onText` → intent scan · `onSessionId` →
`persistence.setSessionId` (+ sessionIds history) · `onActivity` → UI dot ·
`onCompactSummary` → `_fireCompactContinuation` · `onFileTouches` → 📄
telemetry. Claude side-channels ride one `fs.watch` per file in `run/<name>/`
(`watchSeatFiles`, seat-file-watch.js; the dir itself is not watched):
`ctx` (statusline-written context numbers → `session-ctx` + ctxwarn
reminder file), `attn.jsonl` (Notification hook → attention state) and
`delivered.jsonl` (parked-DM drain hook → `delivered` rows). Each is created
empty before its watch opens, and every reader treats an empty file as an absent
one. A new side-channel file needs its own row in the `ctxWatcher` list; stream
seats derive the same numbers from the assistant usage of each turn (no ctxwarn
file).

The window (`windowSize`, argv-merge.js) is the `MODEL_WINDOWS` row for the
model; a `--model …[1m]` launch argument gives 1M to a model the table lacks,
and to the listed model that argument names. Otherwise a CLI report other than
200k is taken as is, and the window is unknown: no percentage, and percentage
reminders do not fire. A clodent-reported window is trusted as before.

**Codex startup prompts.** A codex PTY seat's output is scanned for Codex's own
state sequence, OSC 7501 (`scanCodexState`, attention.js, fed from the pty data
handler by `_scanCodexState`; a sequence split across chunks is carried, an
unknown field is ignored, a malformed one dropped). `state=blocked` with an `id`
(`startup/hooks`, `startup/trust`, `startup/update`: hook review, folder trust,
update) starts a block (`_beginCodexPrompt`): `_codexPrompt` and a codex
`_bootDialog` are set, the seat gets a screen-sourced `permission` attention that
an operator key does not clear, and its ticket lead gets one `permission` dm per
block (a leadless seat goes to the operator inbox, like a shout). While blocked
nothing Clodex originates reaches the pty: `_injectHoldReason` answers
`codex-prompt`, `_gatedDeliver` queues instead of bouncing, and the inject
queue's `blocked()` gate holds any unit already in it; the held units are written
in order once the block ends. `who` and the roster read `blocked on a permission
dialog (Codex startup prompt: <label>)`; `[agent:permit]` aimed at the seat is
refused, since only the operator can answer the prompt in the seat's terminal;
`_checkSpecConfirm` re-arms instead of redelivering, and the window restarts when
the block ends. The block ends on `state=clear` or any later non-blocked state
(`_endCodexPrompt`), on process exit, and on a restart (a new session object). A
Codex build that sends no OSC 7501 behaves as before. Claude seats are not scanned.

A `[agent:context clear]` on a claude seat whose prompt delta is pending
(`_promptDeltaPending`: the freshly assembled realIpc differs from the running
prompt `ipc-prompt-cache` records, or the system prompt file differs from
`system.md`, the body the conversation was launched with) does NOT type
`/clear`: it takes reload's `_coldRespawn` (kill, `_preserveAcrossRestart`,
`create()` without `--resume`, `reattach`, the body as the reload handoff — none
when the clear is body-less), so the fresh process boots on a regenerated
prompt and `bakePrompt(reuse=false)` re-baselines the cache. The typed `/clear`
edge (`refreshPrompt(name,'clear')` + the post-clear continuation) never fires
on that arm. Shadow row `prompt-regen-at-clear` {agent, bytes}.
On a claude pty seat, a reload and this arm hold the seat's mail across the respawn
(`reload-window` / `clear-window`, docs/messaging.md "Clear/reload window"): the
respawned seat carries the hold's generation on `_ctxGen`, and only its own
handoff turn, or its boot-ready on a bodyless clear, releases it. While the
seat is out of the sessions map its name stays addressable: deliveries park
to the held store (`_ctxGapHold`, same doc). Nothing
pending, or a codex or muse seat: the plain `/clear` path, unchanged.
A Clodex-driven compact whose summary lands on such a seat (`_compactRegen`,
from `_fireCompactContinuation`) takes the same `_coldRespawn` with
`resume: true`: `create()` runs with `--resume <the compact's own sessionId>`
and a fresh bake (`_freshBakeOnce`), the notice queue is kept, the compact
continuation becomes the fresh process's turn one through the reload handoff,
and `refreshPrompt(name,'compact')` never fires. Shadow row
`prompt-regen-at-compact` {agent, bytes}; ipc-message `context compact →
resumed with a regenerated prompt`. A compact with no continuation (the CLI's
own auto-compact, a typed `/compact`) keeps today's staging path, and so does
one where only the system prompt file changed: a resume does not take that
file, so a respawn would gain nothing and the difference is staged again.

Two five-minute timers bound a compact that sends no end signal.
`_armCompactValve` releases the latch and the inject guard, `_onCompactStart`'s
clears the compacting indicator. Neither drops the continuation: the first moves
it to `session._compactKept` (memory only, not a compact in flight for a new
compact, though the idle pause and idle clear count it as one)
and its `ipc-message` says the text is kept. The real end delivers it once,
through `_fireCompactContinuation`: the transcript summary, or a stream `compact`
record from a codec with its own context command (`encodeContext`), delivers at
once. The SessionStart line with source `compact`, or any other stream `compact`
record, delivers only once the wire seat's transcript watch has given up
(`COMPACT_ARM_TIMEOUT_MS`, 10 minutes; `_onCompactDone`). A stream compact that
reports failure delivers the continuation too, inside the five minutes or after.
A kept text goes away when the session ends, at a clear or a reload, and when a
newer compact brings its own text, with a log line giving its length
(`_dropCompactKept`); an operator's Compact brings none and leaves it. A text
delivered more than 30 minutes after it was kept gets a first line saying how old
it is (`COMPACT_KEPT_STALE_MS`). A kept text never takes the `_compactRegen`
respawn: mail held by the guard was typed into the CLI at the timer, so the
prompt difference is staged instead. A latch whose `/compact` was never sent
keeps its text for the seat's next compact.

The handoff body a compact, clear or reload resumes from goes through
`_handoffText`. A Claude body over `SPILL_MIN_BYTES` is written to a spill file
and the seat is handed a one-line `@`-pointer to it; that file now ends with a
`---`-separated **resume snapshot** that `_resumeSnapshot` generates — host
version, the cwd repo's head (`git log -1`, sync, 2s; `git: unavailable` on any
failure), the team roster, and the open board as `_taskListText` renders it.
It answers the `[agent:task list]` (plus git log, plus roster) that every lead
spent its first post-compact turn on, at no billed turn. The section is capped
at `SNAPSHOT_MAX_BYTES` with the board truncated last-rows-first; the author's
bytes above the `---` and the injected pointer line are unchanged. The short,
Codex and write-failure paths type the body as before — no snapshot. A team
lead's body is also kept, newest 40, in `spill/handoffs/` of its seat folder
(any agent type and any size up to `SPILL_MAX_BYTES`); the author's bytes and
the pointer line are unchanged by it, and a failure to write it is swallowed.
Its one reader is the Assistant's `brief` read
([operator-assistant.md](operator-assistant.md#how-current-its-answers-are)), on
this machine only; no route, page or intent serves it.

From another node, `GET /api/sessions/:name/describe` (`describeSession` in
remote-wiring.js, `clodexctl describe session X`) is the one assembled view of a
seat: the row, the `/args` projection plus exec grant names (`null` when the
seat has no persisted args), and activity — assistant turns and last-message ts
from the same transcript source `getTranscript` reads, and the parked-delivery
count under `pending/<name>`. A live seat's turns are counted by streaming its
whole transcript (`countTurns` in transcript.js, cached per file and resumed
from the previous end when it grows and the bytes before that end are
unchanged): a record over the per-record cap adds `turnsPartial: true` and
`turnsSkipped: <n>`, and a transcript that cannot be read answers `turns: 0`
with `turnsError: 'missing' | 'replaced' | 'truncated' | 'unreadable'`. A
sleeping assistant's turns are the sum of `countTurns` over its session files in
order (`sleeperTurns`); a file that does not exist is skipped, any other failure
answers `turns: 0` with its `turnsError`, and a sleeper none of whose files
exist answers `turnsError: 'missing'`. A peer on an earlier release ignores
both fields. `clodexctl describe session` prints a partial count as
`turns: N (partial, K skipped)` and a failed one as `turns: - (<turnsError>)`;
`-o json` prints the reply unchanged.

## 3a. Probes (scratch clones)

`[agent:probe] <question + return shape>` … `[agent:end]` forks a research
clone of a Claude seat on a warm copy of its context (`_scratchCloneBegin`,
scratch-clone.js). The clone, named `<parent>-scratch-<hex>`, reads; the
parent idles; the parent's transcript is never cut. The clone's only verb is
`[agent:probe end] <summary>` … `[agent:end]`: the summary reaches the parent
as a dm from sender `scratch` and the clone is retired (`_scratchCloneRetire`
drops its record and seat). Any other intent from the clone is refused, it
receives no messages, and a dm addressed to it bounces.

The parent drops a live clone with `[agent:probe cancel]`. One clone per
parent; a second `begin` while one runs is refused. A clone that exits, or
outlives `SCRATCH_CLONE_CEILING_MS` (45 min), is retired and the parent is
told it ended without a summary.

The `scratch` verbs are aliases routed to the probe arms by
`_handleScratchIntent`: `scratch begin <body>`, `scratch end <summary>` from a
clone, and a bare `scratch cancel`. Every other form — bare `scratch begin`,
`mark`, `rewind`, `end replay`, `cancel <label>` — is the retired in-place
transcript cut and bounces with one line pointing at `[agent:probe]`.

In the sidebar a clone's row carries the clone chip and is muted; its context
menu is the single item Cancel clone, which calls `session:scratch-cancel`.
A probe costs one clone spawn on the forked, cache-warm transcript; it writes
no ledger row of its own.

## 4. Exit, kill, restore

`ptyProc.onExit` runs a **fixed order** (each step depends on the previous
state): mark `session._dead` (later pty ops on a dead handle throw a native
error that takes the process down) → `_sendToSession('session-exit')`
**before** `_cleanup` (cleanup removes the session from the map that window
resolution needs; the reverse order strands a dead sidebar tab) → remote
notify → persistence (only a *bash natural exit* removes the entry — an
`_archived` or `_moving` bash shell keeps it) → `_cleanup`. Both questions are
answered by one leaf, `exitDisposition`: `expected` folds in `_archived` and
`_moving` alongside `_userKilled`/`_shuttingDown` (so neither an archive nor a
move exit raises a crash toast), and the record-drop is its exact complement for
a bash row — `dropRecord === !agentType && !expected`. They are computed together
because a flag added to one and not the other makes an expected exit also drop
the record.

`_cleanup` runs on every exit path and never removes the parked-DM dir, under any
gate — restart routes through `kill()` too; a stale successor's mail is filtered at
read by `drainPending`'s `born` stamp.

`_cleanup` also closes the seat's transcript watch, the one `transcript:pull`
opened (`manager._transcriptWatches`, the reader in transcript-spike.js). A new
session id mid-life moves that watch to the new file from `onSessionId`; a
resumed seat opens a fresh one on its next pull.

**✕ / Cmd+W = archive, not delete** (reshaped v0.15.x, PR #1). Both stop the
PTY but **keep** the record, stamped `archivedAt` (`manager.archive` →
`persistence.setArchived`). Both ask first: `requestArchiveRow` runs
`guardedArchive` (renderer/lib/archive-guard.js), a `confirm()` that adds a
warning when the seat is working, holds an open ticket or leads its team, and
passes `via` (`sidebar` / `shortcut`) so the team feed line reads "archived by
the operator …"; main-side archives (ticket close-out, retire, sleep) pass no
`via` and never ask. The session-exit lands with the row queued in the
renderer's `archivingSessions` map, so `onSessionExit` tears the live tab down
and rebuilds it in place as a **dimmed archived row** (`.session-item.archived`,
"archived — click to resume") — no app restart. Clicking it unarchives
(`setArchived(false)`) then resume-spawns; its ✕ forgets the entry
(`forgetSession` → `session:forget`: `persistence.remove`, or `destroy()` first when the record's worktree is on disk) — a DIFFERENT control from the live
row's ✕, which archives. Archived rows surface via the sidebar status filter
(Minimal/Active/Archived/All); Minimal is Active minus the ticket loop's ephemeral seats (hands, reviewers), except one that needs attention.
Under Minimal, a group header shows a red count of its hidden ephemeral seats that are working or need attention (tooltip names them); clicking it switches the filter to Active.

The record-droppers reachable from the sidebar are three, not one: the ARCHIVED
row's ✕ and the FAILED ghost row's ✕ (both `forgetSession` → `session:forget`: `persistence.remove`, or `destroy()` first when the record's worktree is on disk,
renderer.js), and right-click Delete Session…. Only the last kills a session
process; the two ✕ routes act on a record whose session is already gone.

**Natural exit keeps the entry** for an agent: anything short of an explicit
delete gets `--resume`d the next time its workspace opens. A bash session's
natural exit removes its record (nothing to resume) — but only a genuinely
natural one: `dropRecord` is `!agentType && !expected`, so an app quit, an
archive or a move keeps it. `_userKilled` is in `expected` for a
different reason from the others: `kill()` already called
`getPersistence().remove()` (agent or not) before the pty died,
so the flag only suppresses a redundant second remove — it preserves nothing. A
killed agent's record is gone. A `respawn` kill (`restartSession`,
`applySessionArgs`, `_coldRespawn`) keeps the record.

**Every record-dropper**, sidebar or not: `kill()` itself (not with `respawn`), `destroy()`, Delete
Session…, Delete Workspace… (the seats it kills and its saved rows; a seat live
in another workspace keeps its record), the archived and failed rows' ✕
(`forgetSession`, `session:forget`'s `forgetRecord`, which a record whose tree is on disk reaches only after `destroy()` removed it), team-retire with discard, `sweepReviewerGraveyard`, the
team-review spawn-failure rollback, the seat-import spawn-failure rollback
(remote-wiring.js, drops only when the seat is not live), and all three ticket-seat
spawn-failure rollbacks in `_spawnTicketSeat` (team-tickets.js: the
`_rootBaseBranch`-failed arm, the createWorktree-failed arm, and the
create()-threw catch, which drops only when the seat is not live), the scratch-clone retire (`_scratchCloneRetire`,
scratch-clone.js), and `destroyAssistant` (remote-wiring.js, DELETE on an
assistant record, through `destroy()`). `destroy()` is on the list separately from `kill()`, not
as its caller: `kill()` returns at `if (!s) return;` before its remove, so on an
already-dead seat only `destroy()`'s own drop runs — without it the tree went
and the record naming it stayed (a record pointing at nothing rather than
nothing pointing at a record). The list is the point: a new
`getPersistence().remove()` call site that is not on it is a record dropped
where nobody expects one, and `test/record-dropper-census.test.js` pins every
call site by `file:function` (`dropRecord` is `destroy()`'s, `onProcExit` the
natural-exit drop), so a new one edits that table and this list together. ✕ / Cmd+W archives instead of killing for bash shells
and sandbox rows too.

The ✕ forget (`session:forget`) and Delete Workspace… (`purgeWorkspace`) disarm
the seat's keep-warm hold before the remove, and call `forgetSeatFiles` after it.
`purgeWorkspace` does so for both halves: the saved rows it drops and the live
seats it kills (their record read before `kill` drops it). An assistant seat loses its whole
seat dir (`removeSeat`: client-token, brief.md, memory), any other seat only
its `client-token` and temp folder, so a later seat with the same name never inherits them. The seat's memory profile (`profile.md`) goes with the seat dir: `destroy()`'s
seat-dir drop and `forgetSeatFiles` on an assistant record call `_dropProfile`
first; a plain `kill()`, a respawn and a sleep keep it.
A record carrying `worktree.path` goes through `destroy()` instead, with
`_keepIfDirty` as its `beforeRemove`: a tree `gitWorktree.isDirty` reports
dirty, or cannot inspect, is never removed. Delete Workspace… keeps such a
record archived and re-homed to the default workspace (`_rehomeKept`) and lists
it with its reason (`kept`, `showKeptWorktrees`), as it does a tree whose removal
failed; a clean tree is removed with its record and `pending/<seat>`. The ✕
forget does the same for a record whose tree is on disk: a dirty or
uninspectable tree refuses the forget before `destroy()` runs (`{ ok: false,
error }` naming the path, toasted; the row, the tree and the keep-warm hold
stay), a clean one is removed and the forget proceeds. Its confirm
(`forgetConfirmText`) says so. A record
whose tree is already gone is forgotten without `destroy()`.

**Real delete of a LIVE session = right-click "Delete Session…"** + native
confirm. It routes through `manager.destroy` (`ipc-handlers.js` `session:kill`)
— see the Invariants of docs/map/session-manager.md's kill/destroy section for what it does and in what order. A
worktree-removal failure is toasted by the renderer, and the kept record's row becomes an archived row with ✕.

| Event | sessions.json | Process | UI |
|---|---|---|---|
| Archive (✕ / Cmd+W) | kept, `archivedAt` stamped | killed (SIGKILL fallback 5s, cleared when the pty exits); keep-warm hold disarmed | live tab → dimmed archived row |
| Delete (right-click "Delete Session…") | removed (+ worktree; see `destroy()`) | killed (SIGKILL fallback 5s, cleared when the pty exits); worktree removal awaited, failure toasted; keep-warm hold disarmed; `sessions/<name>/` + its legacy links removed (`removeSeat`), `pending/<name>` removed and held injects (a stream seat's queued outbox too) dropped when the seat is deleted, re-parked to `pending/<name>` when it is kept | tab removed; an archived row with ✕ when the record is kept |
| CLI exits on its own (agent) | entry kept, `exitedAt` stamped (cleared on the next spawn) | dead; not respawned by restore | exited row "exited (code N) — click to resume" (click = resume via `--resume`, with `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` so a turn cut off mid-flight continues, and a tool that was mid-run when the CLI died has no result and may run again; ✕ = forget) |
| Natural exit (bash) | removed only on a genuinely natural exit (see above) | dead | tab removed |
| App quit | kept | all killed (`killAll`, `_shuttingDown`); the process group of every recorded running exec run is SIGKILLed; a run that outlives a crash is ended at the next start when its pid is alive with the recorded start time (`deliverLostExecRuns`) | windows closed |
| Restore after a host restart | kept | respawned (`--resume`); a stream seat whose CLI exits before init with its own no-session line for that id (clodent `clodent: no session <id>`, claude `No conversation found with session ID: <id>`, `resumeRefusedOnExit`) is respawned once as a fresh conversation (`_respawnAfterRefusedResume`), and a failure of that respawn is a failed row (retry / forget), the record kept; its clodex-monitor watches whose watcher died are reported once to the seat as a `reboot` DM and dropped from the registry (`deliverLostMonitors`), nothing re-run | tab rebuilt |
| Restore failure | kept, returned `{failed:true}` | never spawned | failed ghost tab (retry / forget) |
| Restore (archived) | kept | never spawned | dimmed archived row (click = resume) |
| Move (right-click "Move Session…") | kept, `cwd` rewritten (archive stamp cleared) | killed (`_moving`) + respawned (`--resume`) | tab rebuilt under the new folder; failed ghost row if the respawn throws |
| Restart (right-click "Restart Session", or Edit Session with "Restart session now") | kept; `io` (the transport) is kept, and Edit Session's Stream transport box rewrites it (`persistence.setIo`) | killed + respawned (`--resume`) on the entry's `io`; except a live claude stream seat whose Edit Session save differs from both the record it was spawned with (`_spawnRecord`) and the saved record only in `--model`: `applySessionArgs` sends `seatSetModel` (the CLI's `set_model`) instead and persists the args only on its success ack | tab rebuilt as a terminal or a stream pane to match `io`; untouched on an in-place model switch; a failed row (retry / forget) when the respawn fails — the menu restart, the Edit Session restart, a restart whose old process outlives the exit wait, a context reload (`_coldRespawn`) and an account-move restart alike (`failRowOrStash`, `respawnFailed`) |
| Move to peer (right-click "Move to Peer…" ▸ peer) | entry kept, `movedTo` stamped, `archivedAt` set (the local backup; a click resumes a fork) — untouched on failure | killed (`_moving`); transcript + seat dirs shipped via `importSeat`, far box restores it with `mint=false`; not respawned (a refusal to the original commit → respawned like Move; a lost commit reply the re-sent commit doesn't confirm → archived, not respawned) | archived row "moved to <peer>" |
| Move to workspace (right-click "Move to Workspace…" ▸ name) | entry kept, only `workspaceId` rewritten | untouched — keeps running; output buffered until the new window attaches | tab leaves this window, appears in the other (or when it next opens) |
| Sleep (assistant class: idle sweep, or `manager.sleep`) | kept, `archivedAt` + `asleepAt`/`sleepReason` stamped, `sessionId` cleared, cost folded; `sessions/<name>/brief.md` written from the transcript tail | killed as Archive; mid-turn it waits for the turn's result | live tab → dimmed archived row marked asleep, naming what else wakes it (`sleep.wakeOn`); `_sleepNow` sends `retired` with `cause: 'asleep'` before the exit, and `archivedSnapshotFor` carries `asleepAt`/`wakeOn` for a redraw |
| Idle pause (the idle question: `createIdlePauseAsker` in idle-pause.js, five minutes after start-up and hourly; asks when at least 5 live sessions have been idle `idlePauseHours` (default 48, 0 = off) by the later of `activityTs` and their operator input, with none of the exemptions `idleCandidates` names; "Not now" (or Escape) stores the offered names as `idlePauseDeclined` in ui-settings and holds until 5 others qualify or 7 days pass; "Pause automatically from now on" sets `idlePauseAuto` and marks the unticked rows `keepRunning`. With `idlePauseAuto` on, the check asks nothing and pauses every pausable row one at a time, whatever the count and ignoring `idlePauseDeclined`; a record with `keepRunning` (toggled from the row's "Keep running when idle" menu item, carried by `ALWAYS_PRESERVE`) is exempt) | kept, `archivedAt` + `archiveCause: 'idle'` stamped for each ticked session that `pauseIdle` re-checks as still pausable; the rest skipped | killed as Archive | one in-app dialog in every window (`idle-pause:ask`); the first answer wins and `idle-pause:closed` drops the others; paused rows become dimmed archived rows labelled "paused after being idle" (click = resume); an automatic pass broadcasts one `idle-pause:auto` notice |
| Idle clear (any stream seat with `idleClear`: the idle sweep, `_idleClearTick`) | kept, `lastClear` stamped | context cleared through `seatControl(name, 'clear')` once idle `afterMs` with nothing outstanding and no bound open ticket; not again until a new turn is delivered, which `lastClear.pending` carries across a restart; while it is pending the recorded id has no transcript, so a spawn on it starts a fresh conversation instead of `--resume` | unchanged |
| Wake (`manager.wake`) | kept, `archivedAt`/`asleepAt` cleared, `wakes` counted | respawned fresh (`restartSession` `fresh`, no `--resume`) with SessionStart context carrying the seat's profile (if it has one) and then the brief, or resumed on its `sessionId` when the record was not slept (no `asleepAt`: crashed, exited, archived); also woken by a reminder when `sleep.wakeOn` has `'reminder'` (the fire is parked first and drains at init; for a Codex or Muse PTY record it is deferred instead and the reminder store retries it once the seat is live) | tab rebuilt |

Which CLIs support the stream transport is declared per adapter (`stream` block
in cli-adapters.js): `streamFor(type)` gives the argv, the codec module and the
transcript repoint, and `capsFor(type).streamIo` gates the dialogs' Stream
transport box. Claude, codex and muse declare one; codex runs `codex app-server` over
stdio, and muse runs `muse serve` over stdio (its sandbox posture on the serve
command line, its approval mode on the wire, and its wirescope route in the
overlay settings' `endpoint_transport.base_url`, because serve accepts no
`--base-url`). A codec module either exports `decode`/`encodeUser` directly (claude) or
`create(ctx)` returning an instance (codex, whose JSON-RPC needs a handshake,
request ids and server-initiated approvals); `ctx` carries the seat's cwd,
resume id, fork flag, bypass/read-only posture and model. An instance may add
`open()`, wire objects sent at spawn, with the seat busy until the codec's first
`init` record; any decoded record may carry `send`, objects written in order
before its kind is acted on (codex declines approvals this way); an `init` with
`turnEnd` ends the turn (the handshake and a clear), as does a `compact` with
`turnEnd` (muse, whose compaction has no turn bracket), and one with
`transcriptPath` is linked as the seat transcript when the spec's
`transcriptRepoint` is `'record'` (codex: the thread's rollout file); `encodeUser` may return
null to write nothing; `encodeContext('compact'|'clear')` replaces the slash
text for `[agent:context]`; `encodeInterrupt()` backs `seatInterrupt`; and the claude codec's
`encodeSetModel(model)` backs `seatSetModel`, its ack decoding to `control-ack`.

**Move Session…** (right-click, agent rows only) changes a seat's cwd. A move is
"same record, new cwd, restart": `manager.move(name, newCwd)` refuses an unknown
name, a relative or missing or non-directory destination, an unchanged cwd, and a
seat living in a ticket worktree. It sets `_moving` on the live session (read by
`exitDisposition`, so the exit is *expected*), kills the pty with the usual 5s
SIGKILL fallback, waits for the map slot to free, rewrites `cwd`
(`persistence.setCwd`) and re-creates from the surviving record in the same
workspace with `--resume`. It does NOT route through `kill()`, which drops the
persistence record unconditionally — the record is exactly what a move must keep,
and it is what carries everything the respawn is not given. Moving across
workspaces is not offered.

An archived record is un-stamped (`setArchived(name, false)`), and the `create()`
catch arm clears it a SECOND time: that arm re-upserts the snapshot read at the
top of `move()`, which still carries `archivedAt`, and `upsert` spread-merges — so
the stamp comes back unless it is cleared after. The snapshot there must stay an
inline `{ ...entry }` literal: the t491 scanner in
`test/preserve-across-restart.test.js` finds every restart catch arm by that shape,
and hoisting it into a variable makes the arm invisible to it.

A second `move()` while one is in flight is refused off `manager._movingNames`, a
Set of names held for the whole call. Not the live session's `_moving` flag: that
exists only while a session object does, so on a not-live record both callers
passed it, and the loser's catch arm then upserts ITS destination over a seat
running in the winner's.

Team membership is re-derived from the new cwd by `create()`'s own `resolveTeam`.
After a successful respawn `move()` calls `_notifyComposition` twice — `'moved out'` against the old cwd, `'moved in'` against the new — skipped when the team name is the same on both sides; neither failure arm sends one, so a move that fails and is later retried never tells either lead.

Both failure arms — the exit that outlasts `_waitForExit`, and a `create()` that
throws — return `{ ok:false, kept:true, error, type, cwd, team }`, and the renderer
turns that into the same **failed ghost row** the restore path builds
(`addFailedSessionToSidebar`, whose click calls `session:retrySpawn`). On the
create-throws arm the pty is already dead and `session-exit` removed the live tab,
so the ghost is drawn at once. On the exit-timeout arm the pty may still be alive
and its row is still up, so the row identity is stashed in `movingFailed` and the
ghost is drawn from `onSessionExit` instead — like `archivingSessions`. Drawing it
immediately would put two rows under one `data-name`, and drawing it nowhere loses
the seat to the late `session-exit`, whose `removeSession` has no `failed` guard.
The `cwd` the result carries is the one the record actually holds — the destination
when the record was rewritten, the origin when the move never got that far.

**Move to a peer** (`manager.moveToPeer(name, peerId, {farCwd})`, IPC
`session:move-to-peer`) ships the SAME seat to another box. It refuses everything
local Move refuses plus any seat that is not Claude, a seat with no `sessionId`, an
unknown or un-upgraded peer, a peer whose hello lacks the `import` cap, and a
missing transcript — all before the pty is touched. The transcript is composed as
`<claude projects>/<slug of the seat's cwd>/<sessionId>.jsonl`, which is what the
far `commit` will install under; a conversation resumed from another directory
keeps writing under its ORIGINAL slug, so when the composed path is absent the
Clodex-owned `transcript` symlink is realpath'd and used instead, unless it names
a different conversation. The slug is tried first for the real path of the cwd (the folder the Claude CLI writes to when the cwd is a symlink), then for the cwd string; the far `commit` places under the real-path slug when the cwd resolves there. Then it quiesces exactly as Move does (the transcript
file is complete only once the CLI exits) and hands
`PeerConnection.importSeat` a record plus a file list: the transcript, every seat
kind except `run`, `pending/<name>/`, the memory load log and the seat's reminder
rows. `farCwd` defaults to the seat's own cwd and is `path.resolve`d, since the far
`begin` refuses a cwd resolution would change. What does NOT travel: `execCommands`
and privileged intents (a peer must not mint privilege there), `run/`, and
the fields the far `create()` re-seeds itself (`ephemeral`, the review keys,
`pluginGrants`, `wireLabel`, `ticketId`, `rosterSentAt`), `movedTo`
(a seat moved on from a box it was already moved to must not carry the old
destination), and anything behind a symlink inside a seat kind (the walk takes
real files only). Each kind is walked at both spellings: `sessions/<seat>/<kind>` and, when it is a real directory rather than a link, the old per-kind folder (`legacySeatPathFor`), one file name present at both refusing the move. A file name outside `[A-Za-z0-9._-]`, or a `seat/messages/`
entry that is not a depth-1 message name (below), is not dropped but REFUSED,
along with a `sessionId` that is not a uuid, before the pty is touched — the far
staging judges both, and learning that after quiescing would cost a kill and a
respawn. For the same reason the far cwd is PROBED before the pty is touched:
`conn.importBegin` ships the record alone, and a begin refusal (parent folder
missing on the peer, a file in the way, a path inside Clodex's own data) returns
`{ok:false, error}` with NO `kept` key — nothing was killed, so the renderer
shows the sentence inline and leaves the dialog open to correct the path. The
staging that probe opened is aborted (`conn.importAbort`) on the quiesce-timeout
arm, which ships nothing. Before the quiesce the shipment is also sized against the cap the far `begin` reports (`maxBytes`; `IMPORT_MAX_BYTES` when an older peer reports none), and a seat over it is refused with `{ok:false, error}` naming the total, the cap and the largest file, its staging aborted and its pty untouched. The account travels by LABEL, not by path.
Progress rides `session:move-progress`
(`{name, phase, bytes, total, files, fileIndex}`, phases `begin` → `transcript` →
`seat` → `commit`; `bytes`/`total` are bytes across the WHOLE shipment, `files`/
`fileIndex` the count). A commit the peer never answered is probed with
`conn.sessionGet(name)`: found → the success arm; otherwise the commit is
re-POSTed on the same staging id; `ok` → the success arm; any reached refusal or
an unreached re-send → `{ok:false, kept:true, unknown:true, archived:true}` with
the entry archived, unstamped and NOT respawned, since the seat may already run
on the peer.

A seat's messages dir is an added, pre-trusted directory of its CLI, so the
import admits under `seat/messages/` only depth-1 names a Clodex writer
produces (`msg-`, `img-`, `file-`; `isSeatMessageFileName` in
seat-message-names.js), as regular files: any other entry there (`CLAUDE.md`,
`.mcp.json`, `.claude/settings.json`, a subdirectory) fails the whole import,
naming the path. Every spawn and restore re-checks the dir
(`seatMessagesDirRefusal` in seat-layout.js): a symlink, a foreign owner, a
realpath outside `sessions/<name>`, or any entry that is not a regular file
with such a name, and the seat starts without that `--add-dir` and its trust
entry, with a WARN and one inbox note; a mode wider than 0700 on a dir we own
is repaired.

The UI half: right-click an agent row ▸ **Move to Peer…**, whose submenu lists
the peers that are online, carry the `import` cap and are not behind on version —
no eligible peer leaves the item present but disabled, so the feature is
discoverable from a box that cannot yet use it. Only Claude rows get the item
(the manager refuses the others). Picking a peer opens the peer session dialog in
MOVE mode: the name is locked to the travelling seat, the type row is hidden, the
far cwd is prefilled and is the one editable field, and a note says what does not
travel — transcript, memory, messages and reminders do; exec grants and
privileged intents do not, and the account is matched by label on the far box.
The prefill is the seat's own cwd only when the peer runs the SAME OS (hello's
`platform`, surfaced on `status()`); across platforms the local home prefix is
swapped for a guess at the far one (`/home/<user>` on linux, `/Users/<user>` on
darwin, both derived from `os.homedir()` — the browser bundle has no `process`
and no `os.userInfo`) and the note says the folder was guessed and should be
checked. A default nobody doubted is what sent a mac path to a Linux box and
left orphans there. A refusal (nothing quiesced yet) stays inline in the dialog
so the cwd can be corrected and resubmitted; a `{ok:false, kept:true}` failure
closes the dialog and
splits on `respawned`: the far-refusal arm has already brought the seat back up here,
so the row is rebuilt LIVE (terminal, sidebar, switch), while the two arms with nothing
running — the exit timeout and a respawn that threw — draw the ghost retry row. Drawing
a ghost over a live pty is the bug that split invites: its retry throws "already exists"
and its ✕ offers to forget a running seat. A sticky toast tracks `session:move-progress`
while the shipment runs and is replaced on success by one naming the far peer and
anything `dropped`. The success arm DRAWS the archived row itself: the quiesce kill
already fired `session:exit`, which removed the live row, and no `session:list`
refresh follows a move — so the row is rebuilt from a snapshot taken before the
dialog opened, stamped with `movedTo`. `session-restore.js` carries `movedTo` in the
archived payload for the same reason, or the sub-label reverts to a plain "archived"
on the next app start.

On success the source record is stamped `movedTo` and ARCHIVED, never deleted, and
nothing it read is moved or removed: this box keeps the backup. The far copy is
authoritative from then on, so clicking the archived row resumes a FORK — two
conversations from one transcript, diverging. Any failure after quiescing respawns
here from the untouched record and returns `{ok:false, kept:true}`; the record is not
modified on that arm. Unlike local Move, whose two kept arms never leave a seat
running, the far-refusal arm respawns FIRST and only then learns the peer said no, so
it carries `respawned: true` to tell the renderer a live seat needs a real row. That result
also carries `installed` — non-null when the far commit got far enough to leave
the transcript and seat dirs in place. Every later move of that name is then
refused by the far name collision, so the retry has to happen on the far box.

**Move to Workspace…** (right-click, every row type including bash) re-homes a
session to another LOCAL workspace window with no kill and no respawn.
`manager.moveToWorkspace(name, workspaceId)` refuses an unknown name (resolved
against the RECORD, so an archived row moves too), an unknown workspace id and a
move to the workspace the session is already in; a refusal writes nothing. The
effect is one `upsert({name, workspaceId})` plus the same rewrite on the live
Session — every window-bound path already keys on that field
(`_sendToSession` → `windowForSession` → `windowForWorkspace`, `session:list` →
`listForWorkspace`), so the field IS the move.

Both windows are then told directly, never through `_sendToSession`, which
resolves the window from the NEW id and so could not reach the old one. The
source window gets `session:moved-out {name}` and drops its tab with
`removeSession(name, {keepPersisted: true})` — the pty is untouched, only this
terminal is disposed. The destination window, if open, gets `session:moved-in`
carrying exactly the row `session-restore.js` builds for a reattach
(`liveSnapshotFor`, or `archivedSnapshotFor` for an archived record), and mounts
it through `mountRestoredSession` — the same function the restore loop calls, so
the two cannot drift. It does not switch to it: the operator's click landed in
the other window. If the destination is CLOSED nothing is sent and
`pendingOutput` is deliberately not drained; the session appears there when that
workspace next opens, through the ordinary restore.

No team notices fire (the cwd is unchanged). The per-workspace env scope is
applied at SPAWN (`mergeSessionEnv({workspace: …})`), so a moved live seat keeps
the OLD workspace's env until its next restart — by design, since restarting to
refresh env would defeat the point of a move that costs no context.

`restartSession` (engine.js) — shared by the local IPC handler and the peer
restart endpoint. `opts.fresh` drops the resumeId (required for skill roster
changes, which are frozen on resume). A fresh restart is reached from the seat's
restart in the app or a peer's app, from an assistant's wake, and from the lead of
the seat's team with `[agent:team fresh <seat>]` (`_teamFresh`; its refusals are in
docs/teams.md, "A new conversation for a standing seat").

Restore (`app:restore-sessions`) has four branches: an entry with `archivedAt`
comes back `{archived:true}` and is **never spawned** (rendered as a dimmed
archived row); a non-live entry with `exitedAt` comes back `{exited:true}`, also
never spawned; already-running sessions flush their `pendingOutput` as replay
(no respawn); cold entries spawn with `--resume`. A cold entry with no `type`
(a ticket seat's record while its worktree is still being made) is not started
and gets no row; its record is kept, and a later pass restores it once the type
is set. A cold entry that another
path starts while the restore is reaching it (live or in `_creating` after the
resume bake, or when `create()` throws) comes back as the already-running row
with one info line, never `{failed:true}`; the loop waits out `_creating`
first. Failures do **not** remove
persistence — the entry comes back `{failed:true}` for the renderer's ghost-tab
retry/forget UI (silently wiping it caused the pre-v0.5.3 "upgrade kills my
agents" reports). A workspace is restored by one run at a time: engine.js's
`restoreSessionsForWorkspace` is `singleFlightByKey(runRestoreForWorkspace, rowsForJoinedPage)`,
so a call that lands while a run for the same workspace is in flight gets that
run's rows; the entry clears when the run settles, a throw included, and other
workspaces do not wait. The headless start shows its rows to nobody, so it asks
with `quiet: true` and leaves every `pendingOutput` buffered; a web page that
joins such a run gets its live rows re-read when the run ends (`rowsToShow`),
with the buffered output as `replay`, unless no page is on the workspace any more.

### Failed stream turns

A stream turn that ends in an error writes one WARN, sets `turnFailed` (the roster's `last turn failed`) and raises one
OS notification per streak; which results count as an error is in docs/messaging.md ("Failed turn").
`_noteStreamFail` also counts the failed turns in a row, per seat name and conversation id. At the third
(`STREAM_FAIL_NOTICE_AFTER`) a seat on a team sends one notice: to the team's lead when it is another live seat, as an
urgent delivery that wakes it, else, or when that delivery is refused or held, to the operator's inbox (`stream-fail` host note). The wording is in docs/teams.md. A seat on no team is counted and
sends nothing. A delivery that throws is one log line and is not retried. No action is taken on the seat.

- **Continues:** a respawn that resumes the same conversation.
- **Ends:** a clean turn (the result that clears `turnFailed`), a new conversation id (a fresh restart, a clear), and
  a delete or an archive of the seat. After that a new streak has to reach three again.
- **Neither counts nor ends:** a turn that a stop from the operator ended, a result that arrives while the host is
  stopping the process (restart, kill, archive, move, quit), the result of a `/clear` or a compact that succeeded, and a retry inside the CLI.
- **Not persisted:** the count lives in memory (`_streamFails`), so an app restart starts it again at zero.

## 5. Persistence (stores.js)

`initStores(userDataPath, {log, registryDir})` builds every store in
`app.whenReady()` — paths derive inside the factory, so nothing can read
them too early; the `initStores` return is the list. JSON stores under
userData, derived by
`grep -n "path.join(userDataPath, '" stores.js`: sessions, workspaces,
agent-defaults, ui-settings, reminders, notifications, env-scopes, plus
migration-only prompts.json and templates.json. Every one that is rewritten from its own read, and
`accounts.json` and `wire-totals.json` outside this module, reads through
store-json.js's `readStoreJson`: a file that exists but does not parse or has
the wrong shape is moved aside as `<file>.corrupt-<time>` and logged once; a
file that cannot be opened is left where it is and every save to it is refused
and logged once until it reads again; only a missing file starts empty. Three markdown libraries
under `~/.clodex/` (prompt/agent/skill libraries — `execLibrary` and `mcpLibrary`
(`library/mcp/<name>.json`, 0600) are the fourth and fifth library objects but
are JSON, not markdown).

sessions.json entries carry the full respawn recipe (type/cwd/extraArgs/
sessionId/workspaceId/prompt refs/proxy tri-state/agents/deny/tools/skills)
plus setter-added `sessionIds[]` history, label, stripLevel, `createdAt`,
`class`/`sleep`/`template` (assistant policy copied from the template, carried by every restart; `sleep.wakeOn` is `['message']` by default, `'reminder'` opts into reminder wake), `awokeAt` (stamped at create and every wake), `cost` `{usd, turns, at, awakeMs}` (`awakeMs` adds `asleepAt - awokeAt` at each sleep; the CLI's `total_cost_usd` folded per `SEAT_COST_FOLD_MS` and at clear/exit/kill/compact; `sessionIds` keeps the last 20 on assistant-class seats; `clearSessionId` nulls the live id),
`idleClear` `{afterMs}` (opt-in, any class; a template's valid value copied at spawn, carried by every restart, removed or set by `clodexctl patch session <name> --idle-clear off|<ms>`, written at mint from the team role's `idleClear` over the template's, and rewritten on the role's roster seats when the role's value changes in the Roles panel or by `role-set idle-clear:`) and `lastClear` `{at, reason, pending}` (stamped by the idle clear with `pending: true`, which the next delivered turn sets to false, served as `activity.lastClear` by `GET /api/sessions/<name>/describe`),
`worktree` provenance (`setWorktree`, removed with the record on delete),
`archivedAt` (`setArchived`, present only while archived), `autoCompact`
(stored only as `false` to opt out), and three MCP fields: `mcpServers` (the
seat's library selection, create() positional 28, omitted when empty; cleared
by `setMcpServers`, never sent over the peer wire), `mcpApplied`
(`{names, digest, denyRules}` of what the last spawn on any CLI actually loaded,
plus `denied: {server: [tools]}` when a loaded server carries `denyTools` and
`denyUnenforced: true` when the seat's own `--settings` kept those rules out —
the digest covers the unresolved shape and the deny list, never a secret value;
present only when a server loaded) and `mcpUnmanaged` (`true` when the seat's
own extra args carry `--mcp-config` or `--strict-mcp-config`, so Clodex
injected nothing). `.bak` is a LAUNCH SNAPSHOT, not a mirror:
the first `_save` of a process copies the on-disk file to `.bak` and no later
save touches it, so it holds the pre-launch state for the whole session — which
is what survives an upgrade or a bug in the running build. It is only written
from content that parses, and a missing or unparseable file writes nothing and
leaves any existing `.bak` alone. Load falls back to it when sessions.json is
damaged (it does not parse, is not a list, or holds rows but no session record:
quarantined), and on every later read, also after a restart, while that damage
is not recovered: sessions.json is absent and the newest
`sessions.json.corrupt-<time>` was moved aside (the time in its name) later than
`.bak` was last written. Otherwise an absent sessions.json is an empty store, so
deleting sessions.json alone resets the seat list; after damage not yet recovered
the list comes back from `.bak`, and a reset then means removing `.bak` as well.
An unreadable sessions.json refuses to persist and starts empty without reading
`.bak`. So does an absent one while its folder cannot be listed or the date of
`.bak` cannot be read, and no note is raised for that. The outcome of the fallback reaches the operator as a `session-list` host
note in the inbox, through `setRecoveryListener`:

- `restored`: the list was written back. The mtime of `.bak` is then set to now,
  its content untouched, which is what marks the damage as recovered.
- `incomplete`: `.bak` was read but the list could not be written.
- `blocked`: `.bak` could not be read. Every save is refused while that holds.
- `lost`: there is no usable `.bak`. One that is damaged is moved aside too.

`incomplete` and `blocked` are raised once until a read ends in `restored`, in
`lost` or with a readable sessions.json; each read in between tries again.
Rows of the list that are not objects are dropped.

A ticket seat's `cwd` IS its worktree, and its record carries `worktree.main` —
the shared checkout the tree was cut from. A `worktree` pointer naming a tree
that no longer exists is EXPECTED and is not swept: team-retire with discard
removes the tree, an operator can remove one by hand, team-retire with archive on
a dirty or uninspectable tree keeps a record whose pointer outlives the checkout,
and so does the merge gate's not-merged arm followed by a later accept. Every
respawn-from-record path that can meet one (retrySpawn, restore-on-launch,
`restartSession`, `applySessionArgs`, the `[agent:context reload]` intent and
the `[agent:context clear]` that takes its `_coldRespawn` arm)
resolves its cwd through the ONE helper
`SessionManager.resumeCwdOf(entry)`: the `cwd` when it is on disk, else
`worktree.main` when THAT is on disk — logging one line and REWRITING the record
to `{cwd: main}` with the now-unusable `worktree` pointer dropped — else the `cwd`
unchanged, which is a pre-t752 record with nowhere better to go and lands in the
failed-tab retry/forget UI. `rename` is the sixth respawn site and deliberately
does NOT go through it: it refuses any record carrying a `worktree.path` outright,
so it can never meet a stale one. Both halves are pinned by
`test/resume-cwd-tree-fallback.test.js` (a source-shape pin that every site asks
the helper, and a runtime pin of what it answers), whose row set is kept in step
with `test/create-mint-census.test.js`.

The fallback is WRITTEN to the record, not merely returned, and that is the
load-bearing half. `retrySpawn` and restore-on-launch do not route through
`kill()`, so the record survives a `create()` throw: a decision held only in the
return value dies with the throw, and every retry afterwards resolves the vanished
tree again — a permanent ENOENT behind the retry button. Persisted, the record is
already repaired whether or not the spawn lands, and the next call takes the
healthy-record arm instead of falling back a second time.

Nothing else reads the pointer in a way a missing tree breaks:
`_ticketTreeHolder` only scans live sessions; the ticket-dispatch mint's
`claimTree` (team-tickets.js) clears any other record naming a path it mints —
the other two `setWorktree` call sites (`session:markWorktree`, the spawn-intent
mint) do NOT scan, so that self-healing covers the ticket path only; and
`destroy()` has a failure return that KEEPS the record — see the map's
per-return `destroy` invariant for when.

The Delete Session… confirm sentence and the `Worktree removal failed: …` toast
both concern a tree that is already gone.

Do not add a sweep keyed on the path being missing: a missing path is not
evidence a session is dead (an unmounted volume or a moved repo reads
identically), and dropping records on it is the pre-v0.5.3 "upgrade kills my
agents" bug. Clearing only `worktree` while keeping the row is WORSE, not a
compromise — see ALWAYS_PRESERVE in session-manager.js for why absent is the
dangerous state. `resumeCwdOf` is not an exception to that: it drops the pointer
only where it has a `main` to put in `cwd` at the same moment, so the record it
leaves names a checkout that exists rather than nothing at all — and it acts on
one record being resumed, never as a sweep over the store.

The ten restore `create()` sites (every non-mint call past the box registry)
replay one argument tail, positions 10-26, pinned by
`test/create-replay-parity.test.js`: a drifted or dropped trailing argument
fails naming file:line and the position, and only the exceptions its table
lists (importCreate's exec/intents/env, applySessionArgs' patched fields) may differ.

The New Session dialog opens on Name / Type / Working directory / **Mode**;
everything else lives in the collapsed **Advanced** section. Mode is a preset
over the Advanced fields, not a per-session stored key — `Clodex optimized`
writes the default tool denylist, `Standard` writes none; both start at wire
stripping level 1 (`stripLevel` 1), and any edit inside Advanced flips the selector
to `Custom`, which applies nothing. Which of the two a create-mode open starts
on is the `defaultSessionMode` preference (Preferences ▸ Sessions, shipped
`optimized`), read per open so a change applies to the next dialog. A template,
an adopt prefill or the template editor opens as `Custom` with Advanced
expanded, so `collectFormConfig` and template round-trips are unchanged.

Which Advanced rows a type shows — in this dialog and in Edit Session — comes
from the adapter table, `cli-adapters.js` (each entry's `ui` row): `capsFor(type)`
answers a whole-object row and an unlisted type reads as all-false. Codex is
`injectSkills` + `plugins` (both its spawn arm consumes); the roster, subagent,
tool, strip, auto-compact and wire-off rows are Claude `--settings` mechanisms
with no Codex target and stay hidden. A third CLI is a row, not a new gate — and
the offered-skills column may not exceed `createSkillDelivery().providers()`,
which `test/cli-adapters.test.js` pins across the two files.

First launch asks for that preference once, in a **Welcome to Clodex** dialog:
the two modes as radio cards, plus a Skip that leaves the shipped `optimized`.
Either button writes `~/.clodex/setup.json` (registry root, so it outlives the
per-agent run dirs), and `setup:complete` writes the marker and the preference in
ONE handler — a box that never asks again but never applied the answer is the
state that split would allow. The dialog is gated on `document.hasFocus()` like
startup discovery, and the launch that shows it skips discovery, so a first run
raises one modal rather than two. **Run setup again…** (Preferences ▸ Sessions)
reopens it over Preferences at any time, rewriting the marker.

**Templates** (`library/templates/<name>.json`, one file each; templates.json
is migrated into them) store reusable session configs. Base fields
(`id/name/type/cwd/extraArgs`) plus the config subset snapshotted by the
session context menu's **Export as Template…** (agent sessions only):
`proxy/agents/denyBuiltins/disabledTools/disabledSkills/injectSkills` and the
opt-out fields `stripLevel/autoCompact` (present only when non-default), an
assistant seat's `class/sleep`, and of `env` only the keys `filterTemplateEnv`
admits (the ones a template spawn applies). The
store is schemaless (`save`, `saveByName` for Save as Template, and the team and plugin template editors keep the prior file's non-`EDITOR_OWNED` keys; under a new name Save as Template takes them from the picked template).
They write the rest minus `id`, so the fields are additive
— an old `{id,name,type,cwd,extraArgs}` template loads fine (missing config =
clodex defaults at spawn). A template carries NO per-session identity
(`proxyAgent`, minted fresh per spawn) and NO prompt refs (clodex defaults).
Model isn't a field — it rides `extraArgs` (`--model X`), captured verbatim.
Spawn a matching session via `[agent:spawn name:X template:Y]`
(`_handleSpawnIntent`) or by selecting it in the New Session dialog, which
applies the config to the form; Create sends the form plus the template's name in
`session:create`, and `spawnFromParams` applies `class`, `sleep` (with the awake
limit), `idleClear` and the filtered `env` from its own copy of that template, an env line typed
in the form winning. A box placement does not send the name. `Y` resolves TWO ways off one apply seam: a bare
token is a **library name** (case-insensitive exact; ambiguous/missing →
error), while a `Y` containing `/` or starting with `~`/`.` is a **JSON file
path** (expanded, resolved against the spawner's cwd, read + parsed; ENOENT /
bad-JSON / non-object / missing-`type` → error, never a half-configured
spawn). A file template may omit `id`/`name`; reading it is same-trust (the
spawner can already read files with its own tools). cwd precedence is
unchanged (intent > template > error). stripLevel/autoCompact aren't create()
params — they're applied post-create onto the entry (poller re-asserts strip
on relink; autoCompact read from persistence), mirroring the ipc-handlers
`session:create` seed.

An assistant-class template cannot back a ticket or review seat, "Move to Peer…"
refuses an assistant seat, a connected desktop does not list it, and the "pause
idle sessions" question skips it.

## 6. Workspaces

One BrowserWindow per workspace (`SessionManager.windows` map), keyed by a
stable UUID; `'default'` is the original. Sessions carry `workspaceId`;
`session:list` is sender-scoped. The tray lists across workspaces by calling
`getManager().list()` in-process (app-menus.js) — no IPC channel exposes an
unscoped listing, and adding one would hand every workspace's sessions to a
web-host connection bound to a single workspace. Bounds, `lastFocusedAt` and
`open` are persisted per workspace.

Startup restores the window set that was open at quit: `open` is set by
createWindow and cleared on close, and the clear is skipped while `appQuitting`
so quit teardown does not wipe the set. With no flags, only the
most-recently-focused window opens. A headless node has no window set: it starts
the sessions of every recorded workspace (`workspacesToStart`), or of the exact
`CLODEX_WORKSPACES` list.

Closing a window detaches its sessions rather than killing them: `pty-data`
buffers into `session.pendingOutput` (2MB cap, oldest dropped) and replays on
reopen; exit/activity events while detached are dropped and recomputed.
**Delete Workspace…** (Window menu, desktop and web) is the only true workspace delete: confirm →
kill its sessions → remove the record → close the window (a web page on it moves
to another workspace). Ticket seats with a
worktree are destroyed with their tree; any tree that could not be removed is
named in a warning dialog and its seat stays archived in the default workspace. (For a single LIVE
session, right-click **Delete Session…** is the record-dropper; ✕ / Cmd+W on a
live row archives instead. An archived or failed row's ✕ drops its record —
see §4.) Rename: double-click the sidebar header, or File ▸ Rename Workspace….
The `ipc-message` channel broadcasts to every window, so every IPC log shows all
traffic.

Single-instance lock (`app.requestSingleInstanceLock`): a second launch focuses
the existing windows instead of fighting over `~/.clodex/*.sock` and
persistence.

## Invariants (do not break)

- `onExit` order is load-bearing: `_dead` first, `_sendToSession` before
  `_cleanup`, persistence decision before cleanup.
- JsonlWatcher starts reading at EOF on every symlink repoint.
- Restore/respawn failure keeps the persisted entry (`{failed:true}`).
- A restart (`restartSession`, `applySessionArgs`, `_coldRespawn`) stops the process with
  `kill(name, { respawn: true })`: the record stays and the team hears no
  `retired`, so a quit while the old process exits cannot lose the seat.
- Stopping a headless seat (`_stopStream`, and `killAll` on quit) reaps the
  CLI's descendants from a process snapshot before the stream is killed, as the
  terminal path does, so a command in another process group ends too.
- `session:forget` refuses a running seat (`{ ok: false, error: 'running' }`):
  the ✕ on a stale row never drops a live seat's record or seat files.
- A restart that throws re-upserts the entry — a session must never vanish
  because a respawn threw. A different arm from the bullet above: that one
  is restore-on-launch's `failed:true` row, this one writes the record back
  and returns `{ok:false}`.
- ✕ / Cmd+W on a LIVE row archives (keep the record, stamp `archivedAt`). The
  ARCHIVED row's ✕ and the FAILED ghost row's ✕ are different controls
  (`forgetSession`) and DO drop the record unless its worktree holds uncommitted
  work, as do right-click Delete Session…
  and Delete Workspace…. "✕ archives" is true only of a live row.
- `_cleanup` never removes parked DMs (`pending/<name>/`) — `_userKilled` is also true on restart.
- Strip level is not a spawn arg — every kill+create path must re-assert it.
- The append-prompt channel is static per protocol (see messaging.md §6);
  hook script bytes are test-pinned.
- Stores don't exist before whenReady by construction — don't hoist them.
