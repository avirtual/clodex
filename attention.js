// Needs-attention detection: classify Claude Code Notification-hook events.
//
// The CLI's Notification hook is the DETERMINISTIC "session is blocked on the
// human" signal — it fires exactly when the CLI shows a permission dialog or
// parks waiting for input. Everything wire-side is ambiguous by comparison: a
// non-terminal stop followed by silence is indistinguishable from a
// long-running tool call, so no timing heuristic can be trusted near an
// injection path. The hook can.
//
// Three classes, three policies (policy applied in main.js; this stays pure):
//   'permission' — a dialog is OPEN. Badge + notify, and HARD-block dm
//                  injection (even urgent): _injectText ends with Enter,
//                  which would answer the dialog.
//   'idle'       — "waiting for your input" chatter. The session is parked at
//                  its ordinary prompt; that state is already visible
//                  everywhere. Ignored.
//   'other'      — unknown notification (auth failures, future CLI additions).
//                  Badge + notify so it isn't lost, but dm delivery stays
//                  open — there is no evidence a dialog is up.

const PERMISSION_RE = /needs your (permission|approval)|permission to (use|run)|requesting permission|approval required/i;
const IDLE_RE = /waiting for (your )?input/i;
const DIALOG_TYPES = new Set(['permission_prompt', 'elicitation_dialog', 'worker_permission_prompt', 'agent_needs_input']);

// entry: parsed Notification-hook stdin JSON ({ message, title?, ... }).
// Unparseable/empty input classifies as 'other' — an unknown notification is
// worth a badge, and 'other' never gates dm delivery, so over-reporting here
// is a papercut, not a hazard.
function classifyNotification(entry) {
  const msg = (entry && typeof entry.message === 'string') ? entry.message : '';
  const title = (entry && typeof entry.title === 'string') ? entry.title : '';
  const text = `${title} ${msg}`;
  if (entry && DIALOG_TYPES.has(entry.notification_type)) return 'permission';
  if (PERMISSION_RE.test(text)) return 'permission';
  if (IDLE_RE.test(text)) return 'idle';
  return 'other';
}

const BOOT_DIALOGS = [
  { kind: 'added-folder-trust', option: 'Yes,addit', title: 'Addinganewdirectory:', body: "Thissessionhasn'tworkedherebefore", footer: 'Adding:' },
  { kind: 'folder-trust', option: 'Yes,Itrustthisfolder', title: 'Accessingworkspace:', body: 'Quicksafetycheck', footer: null },
  { kind: 'bypass-permissions', options: ['No,exit', 'Yes,Iaccept'], marks: ['ClaudeCoderunninginBypassPermissionsmode', 'Byproceeding,youacceptallresponsibility'], words: 'it asks to accept Bypass Permissions mode' },
  { kind: 'resume-summary', options: ['Resumefromsummary', 'Resumefullsessionas-is'], marks: ['Resumingthefullsession', 'Resumingfromasummary'], words: 'it asks whether to resume from a summary or in full' },
  { kind: 'api-key', options: ['Yes', 'No(recommended)'], marks: ['DetectedacustomAPIkeyinyourenvironment', 'DoyouwanttousethisAPIkey?'], words: 'it asks whether to use the API key in its environment' },
  { kind: 'external-imports', options: ['Yes,allowexternalimports', 'No,disableexternalimports'], marks: ['AllowexternalCLAUDE.mdfileimports?', 'importsfilesoutsidethecurrentworkingdirectory'], words: 'it asks whether to allow external CLAUDE.md imports' },
];
const TRUST_DIALOGS = BOOT_DIALOGS.filter((d) => d.option);
const BOOT_QUESTIONS = BOOT_DIALOGS.filter((d) => d.options);
const VARIANT_OPTIONS = ['Yes,addit', 'Yes,movehere', 'Yes,trustitandapplythem', 'Yes,Itrustthisfolder'];
const VARIANT_NO = ['No,exit', 'No,stayput', 'No,leaveitout', 'No,keepthemoff'];
const VARIANT_TITLES = ['Nowinanewdirectory:', 'Addinganewdirectory:', 'Movingtoanewdirectory:', 'Accessingworkspace:'];
const VARIANT_BODIES = ["Thissessionhasn'tworkedherebefore", 'Itssettingsdeclareprojectpermissionrules', 'Quicksafetycheck'];
const BOOT_FRAME_MAX = 2000;
const BOOT_TAIL_MAX = 600;
const OPTION_GAP_MAX = 120;
const BOX_RULE_RE = /─{8}/;
const PATH_TAIL_RE = /[~/][^─│╭╮╰╯❯]*$/;

function pathAtEnd(seg) {
  const m = PATH_TAIL_RE.exec(seg);
  return m ? m[0] : null;
}

function bootDialogPath(d, frame, tail) {
  const bodyAt = frame.lastIndexOf(d.body);
  const titleAt = frame.lastIndexOf(d.title);
  if (titleAt >= 0) {
    const from = titleAt + d.title.length;
    const to = bodyAt > from ? bodyAt : frame.length;
    return pathAtEnd(frame.slice(from, to));
  }
  if (d.footer && tail.includes(d.footer)) {
    const after = tail.slice(tail.lastIndexOf(d.footer) + d.footer.length);
    const cut = after.indexOf('Entertoconfirm');
    return pathAtEnd(cut >= 0 ? after.slice(0, cut) : after);
  }
  if (bodyAt >= 0) return pathAtEnd(frame.slice(Math.max(0, bodyAt - 400), bodyAt));
  return null;
}

function classifyBootScreen(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, '').replace(/’/g, "'");
  const question = lastQuestion(s);
  const trust = lastOf(s, VARIANT_OPTIONS);
  if (question && (!trust || question.at > trust.at)) return { kind: question.d.kind, path: null, words: question.d.words };
  let hit = null;
  for (const d of TRUST_DIALOGS) {
    const at = s.lastIndexOf(d.option);
    if (at >= 0 && (!hit || at > hit.at)) hit = { d, at };
  }
  const known = hit && classifyKnown(s, hit);
  return known || classifyVariant(s);
}

function lastQuestion(s) {
  let best = null;
  for (const d of BOOT_QUESTIONS) {
    const at = questionAt(s, d);
    if (at >= 0 && (!best || at > best.at)) best = { d, at };
  }
  return best;
}

function questionAt(s, d) {
  const spots = d.options.map((w) => ({ at: s.lastIndexOf(w), end: s.lastIndexOf(w) + w.length })).sort((a, b) => a.at - b.at);
  const [first, last] = spots;
  if (first.at < 0 || last.at - first.end > OPTION_GAP_MAX) return -1;
  const tail = s.slice(last.end);
  if (tail.length > BOOT_TAIL_MAX || BOX_RULE_RE.test(tail)) return -1;
  const frame = s.slice(Math.max(0, first.at - BOOT_FRAME_MAX), first.at);
  return d.marks.some((w) => frame.includes(w)) ? last.at : -1;
}

function classifyKnown(s, { d, at }) {
  const tail = s.slice(at + d.option.length);
  if (tail.length > BOOT_TAIL_MAX || BOX_RULE_RE.test(tail)) return null;
  const head = s.slice(Math.max(0, at - BOOT_FRAME_MAX), at);
  const exitAt = head.lastIndexOf('No,exit');
  if (exitAt < 0) return null;
  const frame = head.slice(0, exitAt);
  const framed = frame.includes(d.body) || frame.includes(d.title) || (!!d.footer && tail.includes(d.footer));
  if (!framed) return null;
  return { kind: d.kind, path: bootDialogPath(d, frame, tail) || null };
}

function lastOf(s, list) {
  let best = null;
  for (const w of list) {
    const at = s.lastIndexOf(w);
    if (at >= 0 && (!best || at > best.at)) best = { w, at };
  }
  return best;
}

function classifyVariant(s) {
  const opt = lastOf(s, VARIANT_OPTIONS);
  if (!opt) return null;
  const tail = s.slice(opt.at + opt.w.length);
  if (tail.length > BOOT_TAIL_MAX || BOX_RULE_RE.test(tail)) return null;
  const head = s.slice(Math.max(0, opt.at - BOOT_FRAME_MAX), opt.at);
  const no = lastOf(head, VARIANT_NO);
  const noInTail = lastOf(tail, VARIANT_NO);
  if (!no && !noInTail) return null;
  const frame = no ? head.slice(0, no.at) : head;
  const title = lastOf(frame, VARIANT_TITLES);
  const body = lastOf(frame, VARIANT_BODIES);
  if (!title && !body) return null;
  const d = { title: title ? title.w : '\0', body: body ? body.w : '\0', footer: null };
  return { kind: 'folder-trust-variant', path: bootDialogPath(d, frame, tail) || null };
}

function bootDialogNote(dialog) {
  if (dialog && dialog.codex) return `Codex's own startup prompt (${codexPromptLabel(dialog.codex)}) is up in its terminal`;
  return `a Claude Code boot dialog is up in its terminal${dialog && (dialog.path || dialog.words) ? `: ${dialog.path || dialog.words}` : ''}`;
}

const CODEX_OSC = '\x1b]7501;';
const CODEX_STATE_CARRY_MAX = 512;
const CODEX_STATES = new Set(['blocked', 'clear', 'idle', 'working']);
const CODEX_FIELD_RE = /^[A-Za-z0-9._/-]{1,80}$/;
const CODEX_PROMPT_LABELS = { 'startup/hooks': 'hook review', 'startup/trust': 'folder trust', 'startup/update': 'update' };
const CODEX_PERMIT_REFUSAL = "a permit cannot answer Codex's own startup prompt: the operator must answer it in the seat's terminal.";
const CODEX_NOT_READY_REASON = 'Codex has not reached its prompt; it may be waiting for sign-in or another question in its terminal';

function codexPromptLabel(id) {
  return CODEX_PROMPT_LABELS[id] || String(id);
}

function parseCodexStateBody(body) {
  const fields = {};
  for (const part of String(body).split(':')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq);
    const value = part.slice(eq + 1);
    if (!CODEX_FIELD_RE.test(key) || !CODEX_FIELD_RE.test(value)) continue;
    if (!(key in fields)) fields[key] = value;
  }
  if (!CODEX_STATES.has(fields.state)) return null;
  if (fields.state === 'blocked' && !fields.id) return null;
  return { state: fields.state, kind: fields.kind || null, id: fields.id || null };
}

function scanCodexState(carry, data) {
  const buf = (typeof carry === 'string' ? carry : '') + String(data == null ? '' : data);
  const events = [];
  let at = 0;
  let rest = '';
  for (;;) {
    const start = buf.indexOf(CODEX_OSC, at);
    if (start < 0) { rest = buf.slice(at); break; }
    const from = start + CODEX_OSC.length;
    let end = -1;
    let termLen = 0;
    for (let i = from; i < buf.length; i++) {
      const c = buf[i];
      if (c === '\x07') { end = i; termLen = 1; break; }
      if (c === '\x1b') {
        if (i + 1 >= buf.length) break;
        end = i; termLen = buf[i + 1] === '\\' ? 2 : 0;
        break;
      }
    }
    if (end < 0) {
      const open = buf.slice(start);
      return { events, carry: open.length <= CODEX_STATE_CARRY_MAX ? open : '' };
    }
    if (termLen) {
      const ev = parseCodexStateBody(buf.slice(from, end));
      if (ev) events.push(ev);
    }
    at = end + (termLen || 0);
  }
  for (let k = Math.min(CODEX_OSC.length - 1, rest.length); k > 0; k--) {
    if (rest.endsWith(CODEX_OSC.slice(0, k))) return { events, carry: CODEX_OSC.slice(0, k) };
  }
  return { events, carry: '' };
}

module.exports = { classifyNotification, classifyBootScreen, bootDialogNote, scanCodexState, codexPromptLabel, CODEX_PERMIT_REFUSAL, CODEX_NOT_READY_REASON };
