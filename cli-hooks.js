
const fs = require('fs');
const crypto = require('node:crypto');
const path = require('path');
const { ensureDir, atomicWriteFileSync } = require('./fs-util');
const { pathFor, runDirFor, seatPathFor } = require('./clodex-paths');
const { ensureSeatLink } = require('./seat-layout');
const { composeDigest } = require('./memory-store');
const { briefPathFor } = require('./assistant-sleep');
const { renderClaudeStatusScript } = require('./statusline');
const { CLAUDE_TOOLS } = require('./catalogs');
const { denyAgentRules } = require('./agents-util');
const { buildCredentialSandbox, closesDataFolder, seatTmpDir } = require('./credential-sandbox');
const { runningInSandboxBox } = require('./sandbox');
const { cwdInData } = require('./seat-import');
const { seatWorkRoot } = require('./ticket-files');
const { intentEnabled } = require('./intent-catalog');
// The horizon is interpolated into the generated drain, so the constant beside
// its reasoning stays the single source — a second literal in a template string
// is exactly the copy that drifts the first time either is touched.
const { NOTICE_MAX_AGE_MS } = require('./notice-queue');
const { CONSOLE_MAX_RECORDS } = require('./bash-console');

const PROFILE_HEADING = "## Your player's profile";
const PROFILE_TRAILER = 'Amend a note with [agent:profile set <key>] <value> or [agent:profile drop <key>]; the game: section is read-only.';
const PROFILE_READONLY_TRAILER = 'This profile is read-only for you.';

function holdsOurs(p, body) {
  let raw;
  try { raw = fs.readFileSync(p, 'utf8'); } catch { return false; }
  if (raw === body) return true;
  try {
    const hooks = JSON.parse(raw).hooks;
    const entries = hooks.SessionStart;
    return Object.keys(hooks).length === 1 && entries.length === 1 && entries[0].hooks.length === 1
      && path.basename(entries[0].hooks[0].command) === 'codex-session-hook.sh';
  } catch { return false; }
}

function tomlString(s) {
  return JSON.stringify(String(s)).replace(/\x7f/g, '\\u007f');
}

function tomlInline(v) {
  if (Array.isArray(v)) return `[${v.map(tomlInline).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.entries(v).map(([k, x]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlString(k)}=${tomlInline(x)}`).join(',')}}`;
  }
  return tomlString(v);
}

// `composeRoster` is injected rather than imported: this module must stay
// electron-free and free of session state, and resolving a team needs both a cwd
// and the live seat list. Absent (or returning null) it simply contributes
// nothing, which is what a non-team seat gets.
function createCliHooks({ REGISTRY_DIR, memoryStore, getUiSettings, nodeInterp, composeRoster = null, getIntents = null, log = null, getUserDataPath = null, getWorkRoot = null, seatFolderSplit = null, getuid = process.getuid ? () => process.getuid() : () => null, seatTmpBase = '/tmp', platform = process.platform }) {
  // The interpreter every generated hook shells out to: the app's own Electron
  // binary run as Node (`ELECTRON_RUN_AS_NODE=1 "<nodeInterp>"`), baked absolute
  // so a Finder/Dock-launched packaged .app never depends on an ambient python3
  // or on launchd's stripped PATH. Electron honors the env var;
  // plain node ignores it, so the same bytes run under node in tests.
  const INTERP = `ELECTRON_RUN_AS_NODE=1 "${nodeInterp}"`;
  // The roster rides HERE, not in the system prompt's team block: composition
  // changes over a seat's life and that block is cache-stable (team-manifest.js
  // formatTeamBlock says so). This file is SessionStart additionalContext —
  // conversation content — so a stale roster is re-baked, never cached.
  //
  // Regenerated, not delivered. A roster injected as a message lands in
  // conversation history, which /compact discards and /clear drops outright; a
  // seat then runs blind with no signal, because an absent roster is
  // indistinguishable from a team of one.
  function writeClaudeDigestFile(name) {
    ensureSeatLink({ root: REGISTRY_DIR, name, kind: 'run', fs });
    ensureDir(runDirFor(REGISTRY_DIR, name));
    const digest = composeDigest(memoryStore.list(name));
    let roster = null;
    try { roster = composeRoster ? composeRoster(name) : null; } catch { roster = null; }
    let brief = null;
    try { brief = fs.readFileSync(briefPathFor(REGISTRY_DIR, name), 'utf-8'); } catch { brief = null; }
    let profile = null;
    try {
      const view = memoryStore.profileGet(name);
      let intents = null;
      try { intents = getIntents ? getIntents(name) : null; } catch { intents = null; }
      const trailer = intentEnabled('profile', intents) ? PROFILE_TRAILER : PROFILE_READONLY_TRAILER;
      profile = view && view.ok && view.profile ? `${PROFILE_HEADING}\n${view.yaml}${trailer}` : null;
    } catch { profile = null; }
    const ctx = `You are the clodex agent named '${name}'.`
      + (digest ? `\n\n${digest}` : '')
      + (roster ? `\n\n${roster}` : '')
      + (profile ? `\n\n${profile}` : '')
      + (brief ? `\n\n${brief}` : '');
    atomicWriteFileSync(pathFor(REGISTRY_DIR, name, 'hookDigest'), JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: ctx }
    }) + '\n');
    return !!digest;
  }

  function seatTmpBlock(dir, uid) {
    return `if [ -n "\${CLAUDE_ENV_FILE:-}" ]; then
  ${INTERP} - "${dir}" "${uid}" "$CLAUDE_ENV_FILE" <<'TMPEOF' || true
const fs = require('fs'), path = require('path');
const [dir, uid, envFile] = process.argv.slice(2);
try {
  for (const d of [path.dirname(dir), dir]) {
    try { fs.mkdirSync(d, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const st = fs.lstatSync(d);
    if (!st.isDirectory() || String(st.uid) !== uid) throw new Error(d + ' is not a folder of this user');
    fs.chmodSync(d, 0o700);
  }
  const line = "export TMPDIR='" + dir.replace(/'/g, "'\\\\''") + "'";
  let have = '';
  try { have = fs.readFileSync(envFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!have.split('\\n').includes(line)) fs.appendFileSync(envFile, (have && !have.endsWith('\\n') ? '\\n' : '') + line + '\\n');
} catch (e) { process.stderr.write('clodex: seat temp folder not set: ' + e.message + '\\n'); }
TMPEOF
fi
`;
  }

  function setupClaudeHook(name, proxyBase = null, proxyAgent = null, denyBuiltins = [], disabledTools = [], disabledSkills = [], wireBase = null, createdAt = null, extraDenyRules = [], stream = false, effort = null, protectCredentials = null, mcpSecretNames = [], mcpDenyRules = [], cwd = null, clodentHome = null, cacheTtl = null, messageCacheTtl = null, toolNames = null, clodentTurns = false) {
    ensureSeatLink({ root: REGISTRY_DIR, name, kind: 'run', fs });
    ensureDir(runDirFor(REGISTRY_DIR, name));
    const linkPath = pathFor(REGISTRY_DIR, name, 'transcript');
    const scriptPath = pathFor(REGISTRY_DIR, name, 'hook');
    const settingsPath = pathFor(REGISTRY_DIR, name, 'settings');
    const outputPath = pathFor(REGISTRY_DIR, name, 'hookOutput');
    const digestPath = pathFor(REGISTRY_DIR, name, 'hookDigest');
    const statusPath = pathFor(REGISTRY_DIR, name, 'statusline');
    const msgDir = path.join(REGISTRY_DIR, 'messages');
    // Shared root, NOT run/<name>/ — it must outlive the run dir this function's
    // cleanup rm -rf's. Read by the SessionStart script (context-reset baseline
    // reset) and the UserPromptSubmit drain below.
    const promptCacheDir = path.join(REGISTRY_DIR, 'promptcache', name);

    const hookOutput = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `You are the clodex agent named '${name}'.`,
      }
    });
    fs.writeFileSync(outputPath, hookOutput + '\n');
    writeClaudeDigestFile(name);

    // The CLI RE-FIRES SessionStart with source=compact, so this hook's
    // additionalContext is re-emitted, not preserved across compaction — which is
    // why the baseline reset below hangs off this event.
    const attnPath = pathFor(REGISTRY_DIR, name, 'attn');
    const script = `#!/bin/bash
set -euo pipefail
INPUT="$(cat)"
TPATH="$(echo "$INPUT" | ${INTERP} -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).transcript_path||""))}catch(e){process.stdout.write("")}})' 2>/dev/null || true)"
if [ -n "$TPATH" ]; then
  TMPLINK="${linkPath}.tmp.$$"
  { ln -sf "$TPATH" "$TMPLINK" && mv -f "$TMPLINK" "${linkPath}"; } || rm -f "$TMPLINK" 2>/dev/null || true
fi
SRC="$(echo "$INPUT" | ${INTERP} -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).source||""))}catch(e){process.stdout.write("")}})' 2>/dev/null || true)"
if [ "$SRC" = "clear" ] || [ "$SRC" = "compact" ]; then
  ${INTERP} - "${promptCacheDir}" <<'RESETEOF' || true
const fs = require('fs'), path = require('path');
const d = process.argv[2];
// Context reset: everything delivered through UserPromptSubmit is gone (cleared
// outright, or summarized away by the compact). The system prompt survives, and
// it holds session.md. Reset the baseline to it and let the normal stage/drain regenerate.
let session = null;
try { session = fs.readFileSync(path.join(d, 'session.md'), 'utf8'); } catch (e) { process.exit(0); }
let notified = null;
try { notified = fs.readFileSync(path.join(d, 'notified.md'), 'utf8'); } catch (e) {}
let system = null, told = null;
try { system = fs.readFileSync(path.join(d, 'system.md'), 'utf8'); } catch (e) {}
try { told = fs.readFileSync(path.join(d, 'system-notified.md'), 'utf8'); } catch (e) {}
const systemMoved = system !== null && told !== system;
if (notified === session && !systemMoved) process.exit(0);
// A staged pair computed against an ADVANCED baseline is invalidated FIRST:
// draining it after the reset would advance notified.md past a delta this reset
// just made wrong. A pair computed against session.md itself (notified.md equals
// it — what session-manager's refreshPrompt stages at this same edge, through a
// different channel and in either order) is the full gap and is kept.
// Unlink-then-write means a torn run leaves no pair and an old baseline, which
// the next spawn simply re-stages.
try { fs.unlinkSync(path.join(d, 'delta.md')); } catch (e) {}
try { fs.unlinkSync(path.join(d, 'next.md')); } catch (e) {}
try { fs.unlinkSync(path.join(d, 'system-next.md')); } catch (e) {}
const reset = (file, text) => {
  const tmp = path.join(d, file + '.tmp.reset.' + process.pid + '.' + Date.now());
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, path.join(d, file));
  } catch (e) { try { fs.unlinkSync(tmp); } catch (e2) {} }
};
reset('notified.md', session);
if (systemMoved) reset('system-notified.md', system);
// This hook does NOT touch session.md, and must not start: the frozen prompt is
// written by create() alone, and refreshPrompt only follows the CLI's own
// transcript snapshot. Unlinking it here once stranded a live seat with NO
// session.md until its next resume re-baked append-prompt.md under a
// conversation 100k+ tokens deep — the 111k-139k bust ipc-prompt-cache.js
// exists to prevent, aimed at the longest-lived seats, since those compact.
RESETEOF
fi
if [ "$SRC" = "compact" ]; then
  printf '%s\\n' '{"hook_event_name":"SessionStart","source":"compact"}' >> "${attnPath}" 2>/dev/null || true
elif [ "$SRC" = "startup" ] || [ "$SRC" = "resume" ]; then
  printf '{"hook_event_name":"SessionStart","source":"%s"}\\n' "$SRC" >> "${attnPath}" 2>/dev/null || true
fi
# compact belongs with startup/clear: all three are context resets, and the
# promptcache branch above already treats compact as one. A compact keeps the
# sessionId, so nothing else re-delivers the digest.
if [ "$SRC" = "startup" ] || [ "$SRC" = "clear" ] || [ "$SRC" = "compact" ]; then
  cat "${digestPath}"
else
  cat "${outputPath}"
fi
`;
    fs.writeFileSync(scriptPath, script, { mode: 0o700 });

    fs.writeFileSync(statusPath, renderClaudeStatusScript(name, !!(wireBase || proxyBase), getUiSettings(), REGISTRY_DIR), { mode: 0o700 });

    const attnScriptPath = pathFor(REGISTRY_DIR, name, 'attnScript');
    fs.writeFileSync(attnPath, '');
    fs.writeFileSync(attnScriptPath, `#!/bin/bash
IN="$(cat)"
printf '%s\\n' "$IN" >> "${attnPath}"
`, { mode: 0o700 });

    const consolePath = pathFor(REGISTRY_DIR, name, 'bashConsole');
    const consoleScriptPath = pathFor(REGISTRY_DIR, name, 'bashConsoleScript');
    fs.writeFileSync(consoleScriptPath, `#!/bin/bash
D="${consolePath}"
mkdir -p "$D" 2>/dev/null || { IFS= read -r -d '' _; exit 0; }
T="$D/.tmp.$$"
cat > "$T" 2>/dev/null || { rm -f "$T" 2>/dev/null; IFS= read -r -d '' _; exit 0; }
S=$(date +%s%N)
case "$S" in ''|*[!0-9]*) S=$(date +%s)000000000;; esac
mv -f "$T" "$D/$S-$$.json" 2>/dev/null || rm -f "$T" 2>/dev/null
for t in "$D"/.tmp.*; do
  [ -e "$t" ] || continue
  q="\${t##*/.tmp.}"
  case "$q" in ''|*[!0-9]*) continue;; esac
  kill -0 "$q" 2>/dev/null || rm -f "$t" 2>/dev/null
done
set -- "$D"/*.json
if [ "$#" -gt ${CONSOLE_MAX_RECORDS} ]; then
  n=$(( $# - ${CONSOLE_MAX_RECORDS} ))
  for f in "$@"; do
    [ "$n" -gt 0 ] || break
    rm -f "$f" 2>/dev/null
    n=$(( n - 1 ))
  done
fi
exit 0
`, { mode: 0o700 });

    const livePath = pathFor(REGISTRY_DIR, name, 'bashLive');
    const liveScriptPath = pathFor(REGISTRY_DIR, name, 'bashLiveScript');
    fs.writeFileSync(liveScriptPath, `#!/bin/bash
[ -e "${livePath}/.watching" ] || { IFS= read -r -d '' _; exit 0; }
IFS= read -r -d '' JS <<'JSEOF' || true
try { require(process.argv[2]).writeObserver(require("fs").readFileSync(0, "utf8"), process.argv[3]); } catch (e) {}
JSEOF
${INTERP} -e "$JS" - "${require.resolve('./bash-live')}" "${livePath}" 2>/dev/null
exit 0
`, { mode: 0o700 });

    const subqDir = path.join(path.dirname(pathFor(REGISTRY_DIR, name, 'intentSocket')), 'subq');
    const identScriptPath = pathFor(REGISTRY_DIR, name, 'identScript');
    fs.writeFileSync(identScriptPath, `#!/bin/bash
IN=$(cat)
case "$IN" in *'"command"'*clodex*|*SubagentStart*|*mcp__clodex__term_exec*|*mcp__clodex__term_read*|*mcp__clodex__dm*|*mcp__clodex__exec*) ;; *) exit 0;; esac
IFS= read -r -d '' JS <<'JSEOF' || true
try {
  const fs = require("fs");
  let cred = process.env.CLODEX_INTENT_CRED || "";
  if (!cred) { try { cred = fs.readFileSync(process.argv[3], "utf8").trim(); } catch (e) {} }
  process.stdout.write(require(process.argv[2]).hookIdentOutput(fs.readFileSync(0, "utf8"), cred, undefined, { identDir: process.argv[4], catalogPath: process.argv[5], subqDir: process.argv[6] }));
} catch (e) {}
JSEOF
printf '%s' "$IN" | ${INTERP} -e "$JS" - "${require.resolve('./intent-socket')}" "${pathFor(REGISTRY_DIR, name, 'intentCred')}" "${path.join(path.dirname(pathFor(REGISTRY_DIR, name, 'intentSocket')), 'ident')}" "${pathFor(REGISTRY_DIR, name, 'mcpCatalog')}" "${subqDir}" 2>/dev/null
exit 0
`, { mode: 0o700 });

    const subqScriptPath = pathFor(REGISTRY_DIR, name, 'subqScript');
    fs.writeFileSync(subqScriptPath, `#!/bin/bash
IN=$(cat)
RE='"agent_id": ?"([A-Za-z0-9@._-]+)"'
case "$IN" in
  *'"SubagentStop"'*) ;;
  *'"tool_name":"Agent"'*|*'"tool_name": "Agent"'*|*'"tool_name":"TaskStop"'*|*'"tool_name": "TaskStop"'*) ;;
  *'"agent_id"'*) [[ $IN =~ $RE ]] && set -- "${subqDir}/\${BASH_REMATCH[1]}"/* && [ -e "$1" ] || exit 0;;
  *) exit 0;;
esac
IFS= read -r -d '' JS <<'JSEOF' || true
try {
  const born = process.argv[6] ? Number(process.argv[6]) : null;
  process.stdout.write(require(process.argv[2]).subqHookOutput(require("fs").readFileSync(0, "utf8"), { dir: process.argv[3], pendingRoot: process.argv[4], seat: process.argv[5], born }));
} catch (e) {}
JSEOF
printf '%s' "$IN" | ${INTERP} -e "$JS" - "${require.resolve('./subq')}" "${subqDir}" "${path.join(REGISTRY_DIR, 'pending')}" "${name}" "${typeof createdAt === 'number' ? createdAt : ''}" 2>/dev/null
exit 0
`, { mode: 0o700 });

    const guardScriptPath = pathFor(REGISTRY_DIR, name, 'bashGuardScript');
    fs.writeFileSync(guardScriptPath, `#!/bin/bash
IFS= read -r -d '' JS <<'JSEOF' || true
try {
  const ticket = process.argv[2];
  let d = null;
  try { d = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch (e) { process.exit(0); }
  const cmd = d && d.tool_input && d.tool_input.command;
  if (typeof cmd !== "string" || !cmd) process.exit(0);
  const BS = String.fromCharCode(92);
  const NL = String.fromCharCode(10);
  const BT = String.fromCharCode(96);
  const segs = [[]];
  let tok = "";
  let had = false;
  let tq = false;
  let q = null;
  const outer = [];
  let uncountedCase = false;
  const push = () => {
    if (had) {
      const s = segs[segs.length - 1];
      const f = outer[outer.length - 1];
      if (f && f.bt && tok === "case" && !tq) uncountedCase = true;
      if (f && !f.bt) {
        const head = f.cmd && !tq;
        if (tok.indexOf("<<") >= 0 && tok.indexOf("<<<") < 0) f.hd = true;
        if (tok === "case" && !tq && !head && !f.hd) uncountedCase = true;
        const p = String(s[s.length - 1] || "");
        if (head) { if (tok === "case") f.inCase++; else if (tok === "esac" && f.inCase > 0) f.inCase--; }
        const named = f.next && !(f.next === "coproc" && tok === "case");
        f.fn = (head || f.next === "function") && !tq && tok.indexOf("=") < 0 && "$<>@*+?!".indexOf(tok.charAt(tok.length - 1)) < 0;
        f.next = head && (tok === "function" || tok === "coproc") && tok;
        f.cmd = named || (head && (["!", "time", "if", "then", "else", "elif", "do", "while", "until", "coproc"].indexOf(tok) >= 0 || (tok === "-p" && p === "time") || (tok === "--" && (p === "time" || (p === "-p" && String(s[s.length - 2] || "") === "time")))));
      }
      s.push(tok);
    }
    tok = ""; had = false; tq = false;
  };
  const popFrame = () => { outer.pop(); const f = outer[outer.length - 1]; if (f && !f.bt) { f.cmd = false; f.fn = false; } };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd.charAt(i);
    if (q) {
      if (c === q) { q = null; continue; }
      if (q === '"' && c === BS && i + 1 < cmd.length) { i++; if (cmd.charAt(i) !== NL) tok += cmd.charAt(i); had = true; tq = true; continue; }
      if (q === '"' && c === BT) { push(); segs.push([]); outer.push({ bt: true }); q = null; continue; }
      if (q === '"' && c === "$" && cmd.charAt(i + 1) === "(") { i++; push(); segs.push([]); outer.push({ bt: false, depth: 0, inCase: 0, ubt: false, cmd: true }); q = null; continue; }
      tok += c; had = true; tq = true; continue;
    }
    const top = outer[outer.length - 1];
    if (top && top.bt && c === BT) { push(); segs.push([]); popFrame(); q = '"'; continue; }
    if (top && !top.bt && c === BT) top.ubt = !top.ubt;
    if (top && !outer.some((f) => f.bt || f.ubt) && c === "#" && !had && (cmd.charAt(i - 1) <= " " || ";&|()".indexOf(cmd.charAt(i - 1)) >= 0)) { while (i + 1 < cmd.length && cmd.charAt(i + 1) !== NL) i++; continue; }
    if (top && !top.bt && c === ")") {
      push();
      if (top.depth === 0 && top.inCase === 0) { segs.push([]); popFrame(); q = '"'; continue; }
      if (top.depth > 0) { top.depth--; top.cmd = false; } else top.cmd = true;
    }
    if (top && !top.bt && c === "(") { push(); let j = i + 1; while (j < cmd.length && cmd.charAt(j) <= " " && cmd.charAt(j) !== NL) j++; if (top.fn && cmd.charAt(j) === ")") { segs.push([]); top.cmd = true; top.next = false; top.fn = false; i = j; continue; } }
    if (top && !top.bt && c === "(") top.depth++;
    if (c === "'" || c === '"') { q = c; had = true; tq = true; continue; }
    if (c === BS && i + 1 < cmd.length) { i++; if (cmd.charAt(i) !== NL) { tok += cmd.charAt(i); had = true; tq = true; } continue; }
    if (c === "{" && cmd.charAt(i + 1) === "}") { i++; tok += "{}"; had = true; continue; }
    if (c === NL) { push(); segs.push([]); if (top && !top.bt) { top.cmd = true; top.next = false; top.fn = false; } continue; }
    if (c <= " ") { push(); continue; }
    if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "{" || c === "}" || c === BT) { push(); segs.push([]); if (top && !top.bt) { top.next = false; top.fn = false; if (c !== ")") top.cmd = c === ";" || c === "&" || c === "|" || (c === "(" && (top.cmd || "$<>".indexOf(cmd.charAt(i - 1)) >= 0) && cmd.charAt(i + 1) !== "(") || (c === "{" && top.cmd && cmd.charAt(i + 1) <= " "); } continue; }
    tok += c; had = true;
  }
  push();
  if (uncountedCase) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: "a " + BT + "case" + BT + " inside a double-quoted $(…) or backtick cannot be examined safely: unquote the substitution or move the case statement out of it" } }));
    process.exit(0);
  }
  const ADD_DENY = ["-A", "--all", "--no-ignore-removal", "-u", "--update"];
  const ADD_PATHS = [".", "./", ":/", "*"];
  const TAKES_ARG = "mcCFt";
  const PREFIX = ["command", "exec", "env"];
  const KPREFIX = ["command", "exec", "env", "nohup"];
  const skipKill = (seg, i) => {
    while (i < seg.length) {
      const t = seg[i];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || KPREFIX.indexOf(t) >= 0) { i++; continue; }
      if (t.split("/").pop() === "sudo") {
        i++;
        while (i < seg.length && seg[i].charAt(0) === "-") { if (/^-[ugCDhprTU]$/.test(seg[i])) i++; i++; }
        continue;
      }
      if (t.split("/").pop() === "timeout") {
        i++;
        while (i < seg.length && seg[i].charAt(0) === "-") { if (seg[i] === "-s" || seg[i] === "-k") i++; i++; }
        i++;
        continue;
      }
      break;
    }
    return i;
  };
  const killHit = (seg) => {
    let i = skipKill(seg, 0);
    let name = seg[i] && seg[i].split("/").pop();
    if (name === "xargs") {
      i++;
      while (i < seg.length && seg[i].charAt(0) === "-") { if (/^-[nILPsEdJR]$/.test(seg[i])) i++; i++; }
      i = skipKill(seg, i);
      name = seg[i] && seg[i].split("/").pop();
      if (name === "kill") return true;
    }
    if (name === "pkill" || name === "killall") return true;
    if (name !== "kill") return false;
    const args = seg.slice(i + 1);
    let j = 0;
    if (args[j] === "-l" || args[j] === "-L") return false;
    if (args[j] === "-s" || args[j] === "-n") j += 2;
    else if (args[j] && args[j] !== "--" && args[j].charAt(0) === "-") j++;
    if (args[j] === "--") j++;
    for (; j < args.length; j++) {
      if (args[j] === "0" || /^-[0-9]+$/.test(args[j])) return true;
    }
    return false;
  };
  let kbad = false;
  for (const seg of segs) {
    if (killHit(seg)) { kbad = true; break; }
  }
  if (kbad) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: "kill by pid, never by pattern: run pgrep -lf <pattern> first, read the list, then kill <pid>. On macOS pkill/killall stop parsing options at the first pattern, so flags after it become more patterns and -f cat matches every /Applications binary; a group or -1 target kills the whole login. For a command that may hang, use timeout or a background run instead of a kill afterwards." } }));
    process.exit(0);
  }
  if (outer.some((f) => !f.bt && f.inCase > 0)) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: "a " + BT + "case" + BT + " inside a double-quoted $(…) kept the substitution open to the end of the line: unquote the substitution or move the case statement out of it" } }));
    process.exit(0);
  }
  if (!ticket) process.exit(0);
  let bad = false;
  for (const seg of segs) {
    let i = 0;
    while (i < seg.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i]) || PREFIX.indexOf(seg[i]) >= 0)) i++;
    if (!seg[i] || seg[i].split("/").pop() !== "git") continue;
    i++;
    while (i < seg.length) {
      const t = seg[i];
      if (t === "-C" || t === "-c") { i += 2; continue; }
      if (t.charAt(0) === "-") { i++; continue; }
      break;
    }
    const sub = seg[i];
    const rest = seg.slice(i + 1);
    if (sub === "add") {
      for (const t of rest) {
        if (ADD_DENY.indexOf(t) >= 0 || ADD_PATHS.indexOf(t) >= 0) { bad = true; break; }
        if (/^-[^-]+$/.test(t) && /[Au]/.test(t)) { bad = true; break; }
      }
    } else if (sub === "commit") {
      for (const t of rest) {
        if (t === "--all") { bad = true; break; }
        if (!/^-[^-]+$/.test(t)) continue;
        let hit = false;
        for (const ch of t.slice(1)) {
          if (ch === "a") { hit = true; break; }
          if (TAKES_ARG.indexOf(ch) >= 0) break;
        }
        if (hit) { bad = true; break; }
      }
    }
    if (bad) break;
  }
  if (!bad) process.exit(0);
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: "ticket " + ticket + ": stage only the paths you edited (git add <path>…) — a whole-tree add sweeps a subagent's in-flight revert into your commit." } }));
} catch (e) {}
JSEOF
${INTERP} -e "$JS" - "$CLODEX_TICKET" 2>/dev/null || exit 1
exit 0
`, { mode: 0o700 });

    const pollStatePath = pathFor(REGISTRY_DIR, name, 'pollState');
    const pollGuardScriptPath = pathFor(REGISTRY_DIR, name, 'pollGuardScript');
    fs.writeFileSync(pollGuardScriptPath, `#!/bin/bash
IFS= read -r -d '' JS <<'JSEOF' || true
try {
  const fs = require("fs");
  const ticket = process.argv[2];
  const statePath = process.argv[3];
  const seat = process.argv[4];
  if (!statePath) process.exit(0);
  let d = null;
  try { d = JSON.parse(fs.readFileSync(0, "utf8")); } catch (e) { process.exit(0); }
  if (!d || d.agent_id) process.exit(0);
  const put = (body) => {
    try {
      const t = statePath + ".tmp." + process.pid;
      fs.writeFileSync(t, body);
      fs.renameSync(t, statePath);
    } catch (e) {}
  };
  const ev = d.hook_event_name;
  const tool = d.tool_name;
  if (ev === "UserPromptSubmit") { put(""); process.exit(0); }
  if (ev === "PostToolUse") {
    const spawned = tool === "Agent" || tool === "Task";
    const bg = tool === "Bash" && d.tool_input && d.tool_input.run_in_background === true;
    if (!spawned && !bg) process.exit(0);
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: "Result arrives as a notification: do not poll for it. End your turn now unless you have unrelated work." } }));
    process.exit(0);
  }
  if (tool !== "Bash") { put(""); process.exit(0); }
  const cmd = d.tool_input && d.tool_input.command;
  if (typeof cmd !== "string" || !cmd.trim()) process.exit(0);
  const norm = cmd.trim().replace(/\\s+/g, " ");
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch (e) {}
  const n = (prev && prev.cmd === norm && typeof prev.n === "number" && prev.n > 0) ? prev.n + 1 : 1;
  put(JSON.stringify({ cmd: norm, n: n }));
  if (n < 3) process.exit(0);
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: (ticket ? "ticket " + ticket : "seat " + seat) + ": third identical Bash call in a row (" + norm.slice(0, 60) + "). Polling cannot make a result arrive sooner and each poll re-bills your whole context. END YOUR TURN — the exec, monitor, subagent or reminder result wakes you. If you genuinely must re-run it, do other work first." } }));
} catch (e) {}
JSEOF
${INTERP} -e "$JS" - "$CLODEX_TICKET" "${pollStatePath}" "${name}" 2>/dev/null || exit 1
exit 0
`, { mode: 0o700 });

    const ackPath = pathFor(REGISTRY_DIR, name, 'acks');
    const ackScriptPath = pathFor(REGISTRY_DIR, name, 'acksScript');
    fs.writeFileSync(ackScriptPath, `#!/bin/bash
[ -s "${ackPath}" ] || exit 0
${INTERP} - "${ackPath}" <<'JSEOF'
const fs = require('fs');
const p = process.argv[2];
const body = fs.readFileSync(p, 'utf8').trim();
fs.truncateSync(p, 0);
if (body) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "UserPromptSubmit", additionalContext: body } }));
}
JSEOF
`, { mode: 0o700 });

    // Zero-loss channel (unlike acks): the drain is an atomic whole-dir
    // rename-claim, mirroring pending-store.drainPending. pendingDir stays at the
    // shared ~/.clodex/pending/<name> root so it survives the run-dir rm -rf on
    // session exit; only the drain SCRIPT lives under run/<name>/.
    const pendingDir = path.join(REGISTRY_DIR, 'pending', name);
    const pendingScriptPath = pathFor(REGISTRY_DIR, name, 'pendingScript');
    const seatMsgDir = ensureSeatLink({ root: REGISTRY_DIR, name, kind: 'messages', fs, log }) ? seatPathFor(REGISTRY_DIR, name, 'messages') : null;
    // This script is registered under BOTH UserPromptSubmit and PostToolUse, so it
    // must NOT hardcode the output hookEventName: Claude Code's docs pair the
    // returned hookEventName with the event that actually fired, and a mismatch is
    // undocumented/unsupported (the additionalContext may be silently dropped). So
    // read the firing event's `hook_event_name` off stdin (the hook input JSON,
    // same as the attn script's `$(cat)`) and echo it back, defaulting to
    // UserPromptSubmit if stdin is absent/unparseable. Read stdin only AFTER the
    // dir guard so the empty case stays a stat-and-exit with no python spawn.
    fs.writeFileSync(pendingScriptPath, `#!/bin/bash
if [ ! -d "${pendingDir}" ]; then
  shopt -s nullglob
  set -- "${path.join(REGISTRY_DIR, 'pending', '.claims', name)}".draining.* "${pendingDir}".draining.*
  [ $# -gt 0 ] || exit 0
fi
IFS= read -r -d '' JS <<'JSEOF' || true
const fs = require('fs'), path = require('path');
const d = process.argv[2];
let ev = 'UserPromptSubmit';
try {
  const _in = JSON.parse(fs.readFileSync(0, 'utf8'));
  ev = _in.hook_event_name || ev;
  // A subagent's tool calls fire the PARENT session's PostToolUse hook, but the
  // additionalContext returned lands in the SUBAGENT's context, not the main
  // agent's — so a consuming rename-claim here would deliver the parked DM into
  // the subagent and lose it on exit. Subagent hook inputs carry agent_id; a
  // main-agent call never does. Bail before the claim so the messages drain at
  // the next main-context event instead (deferred, never lost).
  if (_in.agent_id) process.exit(0);
} catch (e) {}                    // stdin absent/unparseable => safe default
// Inline a spilled-message @-pointer at drain time. The '@\${path}' form in a
// parked delivery is a PTY-stdin affordance (Claude expands @ only when TYPED
// into the prompt); arriving here as additionalContext it is inert text and the
// recipient burns a Read call per message. So when the SAME text drains through
// the hook, inline small files and downgrade large ones to a plain read-pointer.
// The idle-edge PTY drain keeps the @ form untouched (expansion works there).
// Fail-open: any stat/read/containment problem leaves the text byte-unchanged.
// os.path.realpath never throws on a missing path; fs.realpathSync does, so this
// helper preserves the non-throwing contract for the top-level msgroot compute.
function realpath(p) { try { return fs.realpathSync(p); } catch (e) { return path.resolve(p); } }
const msgroot = process.argv[3] ? realpath(process.argv[3]) : '';
function inline_spill(t) {
  const m = t.match(/attached: @(\\S+)/);
  if (!m) return t;               // no spill pointer => nothing to inline
  const p = m[1];
  try {
    const rp = fs.realpathSync(p);
    if (!msgroot || (rp !== msgroot && !rp.startsWith(msgroot + path.sep))) return t;
    if (fs.statSync(rp).size <= 10240) {
      const body = fs.readFileSync(rp, { encoding: 'utf8' }).replace(/\\n+$/, '');
      const head = t.slice(0, m.index).replace(/\\s+$/, '');
      const trailer = t.slice(m.index + m[0].length).trim();
      const out = head + '\\n--- attached file: ' + p + ' ---\\n' + body + '\\n--- end attached file ---';
      return out + (trailer ? '\\n' + trailer : '');
    }
    // too large to inline: strip the @, reword to the plain read-pointer form
    return t.slice(0, m.index) + 'saved to ' + p + ' — read it with your Read tool.' + t.slice(m.index + m[0].length);
  } catch (e) {
    return t;                     // fail-open: recipient can still Read the file
  }
}
// This session's birth stamp, baked in at hook-setup time — the hook cannot read
// sessions.json (it lives in userData, which this script has no path to, and
// giving it one is a worse coupling than the problem). Mirrors drainPending's
// expectedBorn exactly; the two drainers stay single-source-of-truth. Empty =>
// no expectation => deliver everything, the safe direction.
const born_self = process.argv[4] ? Number(process.argv[4]) : null;
// Put a claimed entry back under its original basename (seq order + resend id
// survive), write-then-rename like parkDelivery. Best-effort: a failed restore
// must not abort the drain and lose the rest of the batch.
// The fsyncs are INLINED rather than required from fs-util: this script runs
// standalone out of the run dir, with no path back into an app that may be
// asar-packed. It is the same sequence atomicWriteFileSync performs, and the
// DIRECTORY fsync is the load-bearing half -- without it the rename itself can
// be lost on a crash, putting the message nowhere: the claim already renamed
// the original away, so an unrestored parked message is GONE, not stale.
function restore_parked(base, raw) {
  const tmp = path.join(d, '.' + base + '.tmp');
  try {
    fs.mkdirSync(d, { recursive: true });
    let fd;
    try {
      fd = fs.openSync(tmp, 'w', 0o600);
      const buf = Buffer.from(raw);
      let w = 0;
      while (w < buf.length) {
        const n = fs.writeSync(fd, buf, w, buf.length - w);
        if (!(n > 0)) throw new Error('short write');
        w += n;
      }
      fs.fsyncSync(fd);
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch (e3) {} }
    }
    fs.renameSync(tmp, path.join(d, base));
    let dfd;
    try { dfd = fs.openSync(d, 'r'); fs.fsyncSync(dfd); } catch (e4) {}
    finally { if (dfd !== undefined) { try { fs.closeSync(dfd); } catch (e5) {} } }
    return true;
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e2) {}
    return false;
  }
}
function pid_alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
const claims = path.join(path.dirname(d), '.claims');
const LAUNCH_NONCE = require('crypto').randomBytes(4).toString('hex');
const CLAIM_STALE_MS = 10 * 60 * 1000;
function touch_claim(p) {
  try { const now = new Date(); fs.utimesSync(p, now, now); } catch (e) {}
}
function claim_path(entry) {
  fs.mkdirSync(claims, { recursive: true, mode: 0o700 });
  return path.join(claims, entry);
}
function rehome_orphans() {
  const root = path.dirname(d);
  const prefix = path.basename(d) + '.draining.';
  const listings = [];
  try { listings.push([claims, fs.readdirSync(claims)]); } catch (e) {}
  try { listings.push([root, fs.readdirSync(root).filter(function (n) { return /\\.draining\\.[a-z]+\\.\\d+$/.test(n); })]); } catch (e) {}
  for (const [parent, s] of listings.flatMap(function (l) { return l[1].map(function (e) { return [l[0], e]; }); })) {
    const tag = s.startsWith(prefix) ? /^[a-z]+\\.(\\d+)(?:-([0-9a-f]+))?$/.exec(s.slice(prefix.length)) : null;
    if (!tag) continue;
    const pid = Number(tag[1]);
    const staleOwn = pid === process.pid && tag[2] !== LAUNCH_NONCE;
    let aged;
    try { aged = Date.now() - fs.statSync(path.join(parent, s)).mtimeMs > CLAIM_STALE_MS; } catch (e) { continue; }
    if (!Number.isInteger(pid) || pid <= 0 || (!staleOwn && !aged && pid_alive(pid))) continue;
    let mine;
    try { mine = claim_path(path.basename(d) + '.draining.rehome.' + process.pid); } catch (e) { continue; }
    if (aged) touch_claim(path.join(parent, s));
    try { fs.renameSync(path.join(parent, s), mine); } catch (e) { continue; }
    touch_claim(mine);
    const json = function (n) { return n.endsWith('.json'); };
    let files = [];
    try { files = fs.readdirSync(mine).filter(json); } catch (e) { continue; }
    for (const f of files) {
      try {
        if (fs.existsSync(path.join(d, f)) || restore_parked(f, fs.readFileSync(path.join(mine, f), 'utf8'))) {
          fs.unlinkSync(path.join(mine, f));
        }
      } catch (e) {}
    }
    let left = null;
    try { left = fs.readdirSync(mine).filter(json); } catch (e) {}
    if (left && !left.length) { try { fs.rmSync(mine, { recursive: true, force: true }); } catch (e) {} }
  }
}
rehome_orphans();
let claim;
try {
  claim = claim_path(path.basename(d) + '.draining.hook.' + process.pid);
  touch_claim(d);
  fs.renameSync(d, claim);        // atomic claim; ENOENT => nothing to drain / lost the race
} catch (e) {
  process.exit(0);
}
touch_claim(claim);
const texts = [];
const handed = [];
for (const f of fs.readdirSync(claim).filter(function (n) { return n.endsWith('.json'); }).sort()) {
  try {
    const raw = fs.readFileSync(path.join(claim, f), 'utf8');
    const obj = JSON.parse(raw);
    if (typeof obj.text !== 'string') continue;
    // Generation check, DIRECTIONAL — see drainPending's comment in
    // pending-store.js for the full table. Older = a dead predecessor's mail,
    // discard. Newer = a successor's, and *I* am the stale drainer, so put it
    // back: the claim above already renamed the dir away, so an entry we neither
    // return nor restore is DESTROYED, and destroyed in exactly the race this
    // stamp exists to fix. Symmetric-looking guards are not symmetric when the
    // operation they guard is. Unstamped entries (parked before the stamp
    // existed) deliver.
    if (born_self !== null && typeof obj.born === 'number' && obj.born !== born_self) {
      if (obj.born > born_self) restore_parked(f, raw);
      continue;
    }
    texts.push(inline_spill(obj.text));
    handed.push({ file: f, head: obj.text.slice(0, 200).replace(/[\\r\\n]/g, ' '), dm: typeof obj.dm === 'string' && obj.dm ? obj.dm : null });
  } catch (e) {}                  // skip a corrupt entry, never abort the drain
}
if (texts.length) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: ev,
    additionalContext: texts.join('\\n\\n') } }));
  try {
    fs.appendFileSync(process.argv[5], handed.map(function (h) {
      return JSON.stringify(Object.assign({ ts: Date.now(), ev: ev, file: h.file, head: h.head }, h.dm ? { dm: h.dm } : {}));
    }).join('\\n') + '\\n');
  } catch (e) {}
}
fs.rmSync(claim, { recursive: true, force: true });
JSEOF
${INTERP} -e "$JS" - "${pendingDir}" "${seatMsgDir ? fs.realpathSync(seatMsgDir) : msgDir}" "${typeof createdAt === 'number' ? createdAt : ''}" "${pathFor(REGISTRY_DIR, name, 'delivered')}"
`, { mode: 0o700 });

    // This hook only READS the file — it never consumes it, so the reminder
    // recurs on every submit while over threshold. Deliberate.
    const ctxwarnPath = pathFor(REGISTRY_DIR, name, 'ctxwarn');
    const ctxwarnScriptPath = pathFor(REGISTRY_DIR, name, 'ctxwarnScript');
    fs.writeFileSync(ctxwarnScriptPath, `#!/bin/bash
[ -s "${ctxwarnPath}" ] || exit 0
${INTERP} - "${ctxwarnPath}" <<'JSEOF'
const fs = require('fs');
const body = fs.readFileSync(process.argv[2], 'utf8').trim();
if (body) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "UserPromptSubmit", additionalContext: body } }));
}
JSEOF
`, { mode: 0o700 });

    // The drawer's ATTACHED selections (the Copy button). Unlike ctxwarn this
    // hook CONSUMES the file: an attachment is a hard copy the operator asked
    // to put in the transcript, and once it is in the transcript it is there
    // for good — re-emitting it every turn would stack duplicates of the same
    // text. The one-shot PEEK tier never comes through here at all; it rides
    // the wirescope tail, uncached, and is gone whether or not it was used.
    //
    // Line-delimited so two Copy clicks between one pair of submits both land:
    // the file is a QUEUE, not a slot. Renamed before it is read, so a click
    // landing mid-drain queues into a fresh file rather than being dropped.
    const selectionPath = pathFor(REGISTRY_DIR, name, 'selection');
    const selectionScriptPath = pathFor(REGISTRY_DIR, name, 'selectionScript');
    fs.writeFileSync(selectionScriptPath, `#!/bin/bash
[ -s "${selectionPath}" ] || exit 0
${INTERP} - "${selectionPath}" <<'JSEOF'
const fs = require('fs');
const src = process.argv[2];
const claim = src + '.' + process.pid;
// Claim by RENAME before reading: a Copy click racing this drain writes to a
// fresh file and is delivered next turn, rather than being truncated away.
try { fs.renameSync(src, claim); } catch (e) { process.exit(0); }
let texts = [];
try {
  for (const line of fs.readFileSync(claim, 'utf8').split('\\n')) {
    if (!line.trim()) continue;
    try { const o = JSON.parse(line); if (o && o.text) texts.push(o.text); } catch (e) {}
  }
} catch (e) {}
try { fs.rmSync(claim, { force: true }); } catch (e) {}
if (texts.length) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "UserPromptSubmit", additionalContext: texts.join('\\n\\n') } }));
}
JSEOF
`, { mode: 0o700 });

    // Deferred notices (notice-queue.js): facts a resumed conversation was not
    // born knowing. A SEPARATE mechanism from the ipcdelta drain below, and it
    // stays separate — this queue is at-most-once (claim, read, drop) while the
    // delta is at-least-once, and one drain serving both would silently
    // downgrade the delta. Claude concatenates every hook's additionalContext,
    // so emitting both on one submit already works without merging them.
    //
    // The QUEUE is at the shared ~/.clodex/notices/<name>/ root for the same
    // reason promptcache/ is: a notice outlives the run dir this function's
    // cleanup rm -rf's, and the resume it serves is on the far side of that.
    //
    // Claim-by-rename before reading, like the selection drain: a producer
    // appending mid-drain writes a fresh file and is delivered next turn rather
    // than being consumed unread. The age horizon is applied HERE, not at
    // enqueue — see the constants in notice-queue.js.
    const noticeQueuePath = path.join(REGISTRY_DIR, 'notices', name, 'queue.jsonl');
    const noticeScriptPath = pathFor(REGISTRY_DIR, name, 'noticeScript');
    fs.writeFileSync(noticeScriptPath, `#!/bin/bash
[ -s "${noticeQueuePath}" ] || exit 0
${INTERP} - "${noticeQueuePath}" <<'JSEOF'
const fs = require('fs');
const src = process.argv[2];
const claim = src + '.' + process.pid;
try { fs.renameSync(src, claim); } catch (e) { process.exit(0); }
const MAX_AGE_MS = ${NOTICE_MAX_AGE_MS};
const now = Date.now();
let texts = [];
try {
  for (const line of fs.readFileSync(claim, 'utf8').split('\\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (!o || !o.text) continue;
      // Stale advisories are DROPPED, not delivered late: a seat dormant across
      // a fortnight of releases is better told nothing than told about the
      // third-to-last one.
      if (typeof o.at === 'number' && now - o.at > MAX_AGE_MS) continue;
      texts.push(o.text);
    } catch (e) {}
  }
} catch (e) {}
try { fs.rmSync(claim, { force: true }); } catch (e) {}
if (texts.length) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "UserPromptSubmit", additionalContext: texts.join('\\n\\n') } }));
}
JSEOF
`, { mode: 0o700 });

    // ORDER IS THE MECHANISM: emit delta.md, THEN rename next.md over
    // notified.md, then drop delta.md. The baseline advance is last, so a crash
    // re-delivers the same diff next turn; at-least-once is deliberate.
    // The DATA sits at the shared ~/.clodex/promptcache/<name>/ root, not under
    // run/<name>/, because cleanup rm -rf's the run dir on every exit —
    // including the one before the resume this cache exists to serve.
    const ipcdeltaScriptPath = pathFor(REGISTRY_DIR, name, 'ipcdeltaScript');
    fs.writeFileSync(ipcdeltaScriptPath, `#!/bin/bash
[ -s "${promptCacheDir}/delta.md" ] || exit 0
${INTERP} - "${promptCacheDir}" <<'JSEOF'
const fs = require('fs'), path = require('path');
const d = process.argv[2];
let body = '';
try { body = fs.readFileSync(path.join(d, 'delta.md'), 'utf8').trim(); } catch (e) { process.exit(0); }
if (!body) process.exit(0);
console.log(JSON.stringify({ hookSpecificOutput: {
  hookEventName: "UserPromptSubmit", additionalContext: body } }));
// Only NOW advance last_ipc, and only by atomic rename.
try { fs.renameSync(path.join(d, 'next.md'), path.join(d, 'notified.md')); } catch (e) {}
try { fs.renameSync(path.join(d, 'system-next.md'), path.join(d, 'system-notified.md')); } catch (e) {}
try { fs.unlinkSync(path.join(d, 'delta.md')); } catch (e) {}
JSEOF
`, { mode: 0o700 });

    const toolBoundaryScriptPath = pathFor(REGISTRY_DIR, name, 'toolBoundaryScript');
    if (stream) {
      fs.writeFileSync(toolBoundaryScriptPath, `#!/bin/bash
printf '{"hook_event_name":"PreToolUse","ts":%s000}\\n' "$(date +%s)" >> "${attnPath}" 2>/dev/null || true
exit 0
`, { mode: 0o700 });
    }

    const turnScriptPath = pathFor(REGISTRY_DIR, name, 'turnScript');
    if (clodentTurns) {
      fs.writeFileSync(turnScriptPath, `#!/bin/bash
cat > /dev/null
printf '{"turn_hook":"%s"}\\n' "$1" >> "${attnPath}" 2>/dev/null || true
exit 0
`, { mode: 0o700 });
    }
    const turnHook = (ev) => ({ type: 'command', command: `${turnScriptPath} ${ev}` });

    const settings = {
      statusLine: { type: 'command', command: statusPath },
      voice: { enabled: false },
      voiceEnabled: false,
      ...(typeof effort === 'string' && effort ? { effortLevel: effort } : {}),
      ...(typeof cacheTtl === 'string' && cacheTtl ? { cacheTtl } : {}),
      ...(typeof messageCacheTtl === 'string' && messageCacheTtl ? { messageCacheTtl } : {}),
      hooks: {
        SessionStart: [{
          matcher: '',
          hooks: [{ type: 'command', command: scriptPath }, ...(clodentTurns ? [turnHook('SessionStart')] : [])]
        }],
        ...(clodentTurns ? { Stop: [{ matcher: '', hooks: [turnHook('Stop')] }] } : {}),
        Notification: [{
          matcher: '',
          hooks: [{ type: 'command', command: attnScriptPath }]
        }],
        SubagentStart: [{
          matcher: '',
          hooks: [{ type: 'command', command: identScriptPath }]
        }],
        SubagentStop: [{
          matcher: '',
          hooks: [{ type: 'command', command: subqScriptPath }]
        }],
        PreCompact: [{
          matcher: '',
          hooks: [{ type: 'command', command: attnScriptPath }]
        }],
        UserPromptSubmit: [{
          matcher: '',
          hooks: [
            ...(clodentTurns ? [turnHook('UserPromptSubmit')] : []),
            { type: 'command', command: ipcdeltaScriptPath },
            { type: 'command', command: ackScriptPath },
            { type: 'command', command: pendingScriptPath },
            { type: 'command', command: selectionScriptPath },
            // After ipcdelta, deliberately: a prompt change can alter what the
            // intents below it MEAN, and the notice is a fact about the host
            // rather than a change to the grammar. Not under PostToolUse — like
            // selection, this is turn-boundary content, and draining it
            // mid-loop would land it between two tool calls.
            { type: 'command', command: noticeScriptPath },
            { type: 'command', command: ctxwarnScriptPath },
            { type: 'command', command: pollGuardScriptPath },
          ]
        }],
        PreToolUse: [{
          matcher: 'Bash',
          hooks: [
            { type: 'command', command: liveScriptPath },
            { type: 'command', command: guardScriptPath, onFailure: 'block', timeout: 15 },
            { type: 'command', command: identScriptPath },
          ]
        }, {
          matcher: 'mcp__clodex__term_exec|mcp__clodex__term_read|mcp__clodex__dm|mcp__clodex__exec',
          hooks: [{ type: 'command', command: identScriptPath }]
        }, {
          matcher: '',
          hooks: [
            { type: 'command', command: pollGuardScriptPath, onFailure: 'block', timeout: 15 },
            ...(stream ? [{ type: 'command', command: toolBoundaryScriptPath }] : []),
          ]
        }],
        PostToolUse: [{
          matcher: '',
          hooks: [
            { type: 'command', command: pendingScriptPath },
            { type: 'command', command: subqScriptPath },
          ]
        }, {
          matcher: 'Bash',
          hooks: [
            { type: 'command', command: consoleScriptPath },
          ]
        }, {
          matcher: 'Bash',
          hooks: [
            { type: 'command', command: pollGuardScriptPath },
          ]
        }, {
          matcher: 'Agent|Task',
          hooks: [
            { type: 'command', command: pollGuardScriptPath },
          ]
        }],
        PostToolUseFailure: [{
          matcher: 'Bash',
          hooks: [
            { type: 'command', command: consoleScriptPath },
          ]
        }]
      }
    };
    // The --settings env block outranks the project's .claude/settings.json, so
    // this wins even in repos that set their own ANTHROPIC_BASE_URL. wireBase
    // (shadow tee) sits in front and chains to any external proxy upstream.
    if (wireBase) {
      settings.env = { ANTHROPIC_BASE_URL: `${wireBase}/anthropic`, CLAUDE_CODE_GATEWAY_HINT_HEADERS: '1' };
    } else if (proxyBase) {
      settings.env = {
        ANTHROPIC_BASE_URL: `${proxyBase}/agent/${proxyAgent || name}/anthropic`,
        CLAUDE_CODE_GATEWAY_HINT_HEADERS: '1',
      };
    }
    // Built-in subagents stay registered unless denied here. Tool names are
    // filtered against the catalog because a stale name makes the CLI warn
    // "matches no known tool" on every startup.
    const toolSet = new Set([...CLAUDE_TOOLS, ...(Array.isArray(toolNames) ? toolNames : [])]);
    const workRoot = seatWorkRoot({ seatFolderSplit, getWorkRoot });
    const inBox = runningInSandboxBox(process.env);
    const guard = Array.isArray(protectCredentials)
      ? buildCredentialSandbox({
        registryDir: REGISTRY_DIR, list: protectCredentials, seatSocket: pathFor(REGISTRY_DIR, name, 'intentSocket'), inBox, mcpSecretNames, userDataPath: getUserDataPath ? getUserDataPath() : null, cwd, codexHome: process.env.CODEX_HOME, clodentHomes: [process.env.CLODENT_HOME, clodentHome], workRoot, platform,
      })
      : null;
    const cwdTrouble = log && cwd && guard && closesDataFolder({ workRoot, inBox, platform }) ? cwdInData(cwd, REGISTRY_DIR, { fs, platform }) : null;
    if (cwdTrouble) {
      log.warn('sandbox', `${name}: ${cwdTrouble}`);
    }
    const uid = getuid();
    const seatTmp = guard && guard.sandbox ? seatTmpDir({ root: REGISTRY_DIR, name, uid, base: seatTmpBase }) : null;
    if (seatTmp) fs.appendFileSync(scriptPath, seatTmpBlock(seatTmp, uid));
    const denyRules = [...new Set([
      ...denyAgentRules(denyBuiltins),
      ...(Array.isArray(disabledTools) ? disabledTools : []).filter((t) => toolSet.has(t)),
      ...(Array.isArray(extraDenyRules) ? extraDenyRules : []).filter(Boolean),
      ...(Array.isArray(mcpDenyRules) ? mcpDenyRules : []).filter((r) => typeof r === 'string' && r),
      ...(guard ? guard.deny : []),
    ])];
    if (denyRules.length) settings.permissions = { deny: denyRules };
    if (guard && guard.ask.length) settings.permissions = { ...(settings.permissions || {}), ask: guard.ask };
    if (guard && guard.sandbox) settings.sandbox = guard.sandbox;
    // skillOverrides:{name:"off"} REMOVES the skill from the injected roster,
    // reclaiming its per-turn tokens; a Skill(name) deny still pays the listing.
    const skillsOff = [...new Set((Array.isArray(disabledSkills) ? disabledSkills : []).filter(Boolean))];
    if (skillsOff.length) {
      settings.skillOverrides = Object.fromEntries(skillsOff.map((s) => [s, 'off']));
    }
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
    return settingsPath;
  }

  function setupCodexHook(name) {
    ensureSeatLink({ root: REGISTRY_DIR, name, kind: 'run', fs });
    ensureDir(runDirFor(REGISTRY_DIR, name));
    const scriptPath = path.join(REGISTRY_DIR, 'codex-session-hook.sh');
    const outputPath = pathFor(REGISTRY_DIR, name, 'hookOutput');

    // Pre-render hook output: the agent NAME only. The protocol prompt ships via
    // model_instructions_file and is static across agents (prefix-cache sharing);
    // only the name rides additionalContext. Codex flattens additionalContext to
    // a wall of text — unacceptable for the full protocol, fine for one line.
    const hookOutput = JSON.stringify({
      suppressOutput: true,
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `You are the clodex agent named '${name}'.`,
      }
    });
    fs.writeFileSync(outputPath, hookOutput + '\n');

    // $NAME resolves at RUNTIME, so the run/<name>/ paths are rebuilt here in
    // bash — keep in lockstep with clodex-paths.js (transcript.jsonl,
    // hook-output.json).
    const script = `#!/bin/bash
set -euo pipefail
NAME="\${WB_WRAP_NAME:-}"
[ -z "$NAME" ] && { IFS= read -r -d '' _ || true; exit 0; }
INPUT="$(cat)"
TPATH="$(echo "$INPUT" | ${INTERP} -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).transcript_path||""))}catch(e){process.stdout.write("")}})' 2>/dev/null || true)"
RUNDIR="${REGISTRY_DIR}/run/\${NAME}"
if [ -n "$TPATH" ]; then
  LINK="\${RUNDIR}/transcript.jsonl"
  TMPLINK="\${LINK}.tmp.$$"
  { mkdir -p "$RUNDIR" && ln -sf "$TPATH" "$TMPLINK" && mv -f "$TMPLINK" "$LINK"; } || rm -f "$TMPLINK" 2>/dev/null || true
fi
OUTPUT="\${RUNDIR}/hook-output.json"
[ -f "$OUTPUT" ] && cat "$OUTPUT" || exit 0
`;
    fs.writeFileSync(scriptPath, script, { mode: 0o700 });
    return codexHookOverride(scriptPath);
  }

  function codexSessionStart(scriptPath) {
    return [{ matcher: '', hooks: [{ type: 'command', command: scriptPath }] }];
  }

  function codexHooksBody(scriptPath) {
    return JSON.stringify({ hooks: { SessionStart: codexSessionStart(scriptPath) } });
  }

  function codexHookOverride(scriptPath) {
    return `hooks.SessionStart=${tomlInline(codexSessionStart(scriptPath))}`;
  }

  // rmSync on a symlink removes the LINK, so the real dir is named first or exit
  // leaves it behind. SHARED pending/<name>/, codex-session-hook.sh and
  // sessions/<name>/ are deliberately untouched.
  function dropRunDir(name) {
    try { fs.rmSync(runDirFor(REGISTRY_DIR, name), { recursive: true, force: true }); } catch {}
    try { fs.rmSync(seatPathFor(REGISTRY_DIR, name, 'run'), { recursive: true, force: true }); } catch {}
  }

  function cleanupClaudeHook(name) {
    dropRunDir(name);
  }

  function cleanupMuseSeat(name) {
    dropRunDir(name);
  }

  function cleanupCodexHook(name, cwd) {
    dropRunDir(name);
    restoreCodexHooks(cwd);
  }

  function restoreCodexHooks(cwd) {
    const codexDir = path.join(cwd, '.codex');
    const hooksPath = path.join(codexDir, 'hooks.json');
    const backupPath = hooksPath + '.wb-wrap-backup';
    const body = codexHooksBody(path.join(REGISTRY_DIR, 'codex-session-hook.sh'));
    if (fs.existsSync(backupPath)) {
      if (holdsOurs(hooksPath, body) || !fs.existsSync(hooksPath)) {
        try { fs.renameSync(backupPath, hooksPath); } catch {}
      } else {
        try { fs.unlinkSync(backupPath); } catch {}
      }
    } else if (fs.existsSync(hooksPath)) {
      // Remove ONLY a file that still holds the config we generated. With two
      // codex seats in one cwd the backup is made once (guarded) and consumed
      // by whichever exits first, restoring the user's file — so the second
      // exit arrives with no backup and the ORIGINAL on disk. Unlinking on
      // "no backup exists" deleted it. Never remove what we did not write.
      let ours = false;
      try { ours = fs.readFileSync(hooksPath, 'utf8') === body; } catch {}
      if (ours) {
        try { fs.unlinkSync(hooksPath); } catch {}
        try { fs.rmdirSync(codexDir); } catch {}
      }
    }
  }

  function reconcileCodexHooks(records, liveCwds) {
    const live = new Set();
    for (const c of liveCwds || []) if (typeof c === 'string' && c) live.add(path.resolve(c));
    const seen = new Set();
    for (const r of records || []) {
      if (!r || r.type !== 'codex' || typeof r.cwd !== 'string' || !r.cwd) continue;
      const cwd = path.resolve(r.cwd);
      if (live.has(cwd) || seen.has(cwd)) continue;
      seen.add(cwd);
      try { restoreCodexHooks(cwd); } catch {}
    }
  }

  function writeMcpConfig(name, servers = {}) {
    ensureSeatLink({ root: REGISTRY_DIR, name, kind: 'run', fs });
    ensureDir(runDirFor(REGISTRY_DIR, name));
    const mcpPath = pathFor(REGISTRY_DIR, name, 'mcpConfig');
    const config = {
      mcpServers: {
        ...(servers && typeof servers === 'object' ? servers : {}),
        clodex: {
          command: nodeInterp,
          args: [require.resolve('./cli/bin/clodex-mcp.js')],
          env: { ELECTRON_RUN_AS_NODE: '1' },
        },
      },
    };
    fs.writeFileSync(mcpPath, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.chmodSync(mcpPath, 0o600);
    return mcpPath;
  }

  function catalogRev(tools, briefs) {
    return crypto.createHash('sha1').update(JSON.stringify({ tools, briefs })).digest('hex').slice(0, 16);
  }

  function writeMcpCatalog(name, catalog) {
    ensureSeatLink({ root: REGISTRY_DIR, name, kind: 'run', fs });
    ensureDir(runDirFor(REGISTRY_DIR, name));
    const p = pathFor(REGISTRY_DIR, name, 'mcpCatalog');
    const tools = JSON.parse(JSON.stringify((catalog && catalog.tools) || []));
    const briefs = ((catalog && catalog.briefs) || []).map(String);
    const rev = catalogRev(tools, briefs);
    let prev = null;
    try { prev = JSON.parse(fs.readFileSync(p, 'utf8')).rev; } catch {}
    if (prev === rev) return { path: p, rev, changed: false };
    atomicWriteFileSync(p, JSON.stringify({ v: 1, rev, tools, briefs }));
    fs.chmodSync(p, 0o600);
    return { path: p, rev, changed: true };
  }

  function readMcpCatalog(name) {
    try {
      const c = JSON.parse(fs.readFileSync(pathFor(REGISTRY_DIR, name, 'mcpCatalog'), 'utf8'));
      return { tools: Array.isArray(c.tools) ? c.tools : [], briefs: Array.isArray(c.briefs) ? c.briefs : [] };
    } catch {
      return { tools: [], briefs: [] };
    }
  }

  return {
    writeClaudeDigestFile, setupClaudeHook, setupCodexHook, writeMcpConfig, writeMcpCatalog, readMcpCatalog,
    cleanupClaudeHook, cleanupCodexHook, cleanupMuseSeat, reconcileCodexHooks,
  };
}

module.exports = { createCliHooks };
