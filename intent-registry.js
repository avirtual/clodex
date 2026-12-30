// The single table three consumers read (the scanner's parse chain, intent
// extraction in session-manager, and the handler's routing switch). Do not
// reintroduce a parallel verb list in any of them.

const {
  GATEABLE_INTENTS,
  PRIVILEGED_INTENTS,
  LIVING_MARK,
  intentEnabled,
  intentsAllowlistFromChecked,
  withoutPrivilegedIntents,
} = require('./intent-catalog');
const { DEFAULT_PLUGIN_SCOPE, seatHasPlugin } = require('./plugin-api');
const { PLUGIN_GLYPH, pluginGlyphOk } = require('./intent-glyphs');
const { AGENT_NAME_RE } = require('./catalogs');
const { isFilenameToken } = require('./exec-schema');
const PLUGIN_REPLY_WAIT_MS = 30 * 1000;
const PLUGIN_REPLY_WAIT_MAX_MS = 470 * 1000;
const REPLY_ERROR_RE = /^\[agent:[^\]]+\] error: /;

// `parse` receives the CLEANED, TRIMMED line; the scanner shell owns cleanLine/trim and the escape check.

const DM_REF_RE = /^[A-Za-z0-9._-]{1,48}$/;

function parseDm(cleaned) {
  const m = cleaned.match(/^\[agent:dm\s+(\S+?)((?:\s+(?:urgent|ref:[^\s\]]*))*)\]\s*(.*)/s);
  if (!m) return null;
  let urgent = false;
  let ref = null;
  for (const tok of m[2].split(/\s+/).filter(Boolean)) {
    if (tok === 'urgent') {
      if (urgent) return null;
      urgent = true;
      continue;
    }
    if (ref !== null || !DM_REF_RE.test(tok.slice(4))) return null;
    ref = tok.slice(4);
  }
  return ref === null ? { type: 'dm', target: m[1], urgent, body: m[3] } : { type: 'dm', target: m[1], urgent, ref, body: m[3] };
}

function parseSub(cleaned) {
  const m = cleaned.match(/^\[agent:sub\s+(\S+)\]\s*(.*)/s);
  return m ? { type: 'sub', target: m[1], body: m[2] } : null;
}

function parseResend(cleaned) {
  const m = cleaned.match(/^\[agent:resend\s+([a-z0-9]+)\]\s*$/i);
  return m ? { type: 'resend', id: m[1].toLowerCase() } : null;
}

function parseWho(cleaned) {
  return /^\[agent:who\]\s*$/.test(cleaned) ? { type: 'who' } : null;
}

const DMS_UNIT_MS = { m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000, w: 7 * 24 * 60 * 60 * 1000 };

function parseDms(cleaned) {
  const m = cleaned.match(/^\[agent:dms(?:\s+([^\]]*?))?\s*\]\s*(.*)$/);
  if (!m) return null;
  const toks = (m[1] || '').split(/\s+/).filter(Boolean);
  const sub = toks.length ? toks.shift().toLowerCase() : null;
  const out = { type: 'dms', sub, target: null, id: null, words: '', sinceMs: null, limit: null, beforeId: null, bad: null };
  const rest = [];
  for (const t of toks) {
    let o;
    if ((o = t.match(/^since:(\d{1,5})([mhdw])$/i))) out.sinceMs = Number(o[1]) * DMS_UNIT_MS[o[2].toLowerCase()];
    else if ((o = t.match(/^limit:(\d{1,3})$/i))) out.limit = Number(o[1]);
    else if ((o = t.match(/^before:(\S+)$/i))) out.beforeId = o[1];
    else if (/^(since|limit|before):/i.test(t)) out.bad = out.bad || t;
    else rest.push(t);
  }
  if (sub === 'with') out.target = rest.shift() || null;
  if (sub === 'id') out.id = rest.shift() || null;
  out.words = [...rest, m[2].trim()].filter(Boolean).join(' ');
  return out;
}

function parseName(cleaned) {
  return /^\[agent:name\]\s*$/.test(cleaned) ? { type: 'name' } : null;
}

function parseContext(cleaned) {
  const m = cleaned.match(/^\[agent:context\s+(\S+)\]\s*(.*)/s);
  return m ? { type: 'context', sub: m[1].toLowerCase(), body: m[2] } : null;
}

function parseScratch(cleaned) {
  const m = cleaned.match(/^\[agent:scratch\s+(begin|end|cancel|mark|rewind)((?:\s+[^\]\s]+)*)\s*\]\s*(.*)$/s);
  if (!m) return null;
  const sub = `${m[1]}${m[2]}`.trim().toLowerCase().replace(/\s+/g, ' ');
  return { type: 'scratch', sub, body: m[3] };
}

function parseProbe(cleaned) {
  const m = cleaned.match(/^\[agent:probe(?:\s+([^\]]*?))?\s*\]\s*(.*)$/s);
  if (!m) return null;
  const head = (m[1] || '').trim().toLowerCase();
  return { type: 'probe', sub: head || 'begin', body: m[2] };
}

function parseMemory(cleaned) {
  const m = cleaned.match(/^\[agent:memory\s+(\S+)\]\s*(.*)/s);
  return m ? { type: 'memory', sub: m[1].toLowerCase(), body: m[2] } : null;
}

function parseProfile(cleaned) {
  const m = cleaned.match(/^\[agent:profile(?:\s+([^\]\s]+))?(?:\s+([^\]\s]+))?\s*\]\s*(.*)$/s);
  return m ? { type: 'profile', sub: (m[1] || '').toLowerCase(), key: m[2] || '', body: m[3] } : null;
}

function parseFile(cleaned) {
  const m = cleaned.match(/^\[agent:file\s+(\S+)\s+(.+?)\]\s*$/);
  return m ? { type: 'file', sub: m[1].toLowerCase(), path: m[2].trim() } : null;
}

function parseExec(cleaned) {
  const m = cleaned.match(/^\[agent:exec\s+(\S+)\]\s*(.*)/s);
  return m ? { type: 'exec', cmd: m[1], body: m[2] } : null;
}

// Body-based, not bracket-based, and that is forced: a shell command contains
// `]`, quotes and arbitrary bytes, so any argument inside the brackets would
// need an escaping scheme the agent has to get right on every command. The body
// takes the line verbatim and drawer-avail's vetTermCommand is what refuses the
// bytes that must not reach a PTY.
// The BODY is taken from the uncleaned line when one is available, and that is
// the whole reason this row reads a second argument. The scanner strips ANSI
// before any row parses, so `[agent:term exec] echo a<ESC>[Kb` would otherwise
// reach vetTermCommand as `echo ab` — a command the agent did not write, quietly
// rewritten and then RUN, which is exactly what "rejected, not stripped" exists
// to prevent. Vetting sees the escape and refuses it instead.
//
// Guarded by re-parsing: the raw line is only trusted when it yields the same
// verb and sub, so a decorator or an escape sitting inside the BRACKETS (where
// the strip is what made the line parse at all) falls back to the cleaned body
// rather than losing the intent.
function parseTerm(cleaned, raw) {
  const RE = /^\[agent:term\s+(\S+)\]\s*(.*)/s;
  const m = cleaned.match(RE);
  if (!m) return null;
  const sub = m[1].toLowerCase();
  let body = m[2];
  if (typeof raw === 'string' && raw !== cleaned) {
    const rm = raw.match(RE);
    if (rm && rm[1].toLowerCase() === sub) body = rm[2];
  }
  return { type: 'term', sub, body };
}

function parseCtl(cleaned) {
  const m = cleaned.match(/^\[agent:ctl\s+([A-Za-z0-9._-]{1,32})\]\s*([^\n]*)/);
  return m ? { type: 'ctl', ctx: m[1], line: m[2].trim() } : null;
}

function parseRemind(cleaned) {
  const m = cleaned.match(/^\[agent:remind\s+([^\]]+)\]\s*(.*)/s);
  return m ? { type: 'remind', spec: m[1].trim(), body: m[2] } : null;
}

function parseShout(cleaned) {
  const m = cleaned.match(/^\[agent:shout\]\s*(.*)/s);
  if (m) return { type: 'shout', body: m[1] };
  const a = cleaned.match(/^\[agent:shout ask\]\s*(.*)/s);
  if (a) return { type: 'shout', sub: 'ask', body: a[1] };
  if (/^\[agent:shout list\]/.test(cleaned)) return { type: 'shout', sub: 'list', body: '' };
  const r = cleaned.match(/^\[agent:shout resolve ([A-Za-z0-9]{1,16}) ([a-z]{1,16})\]\s*([^\n]*)/);
  return r ? { type: 'shout', sub: 'resolve', id: r[1], state: r[2], body: r[3] } : null;
}

function parseTeamReview(cleaned) {
  const m = cleaned.match(/^\[agent:team-review\]\s*(.*)/s);
  return m ? { type: 'team-review', body: m[1] } : null;
}

function parseReviewDone(cleaned) {
  const m = cleaned.match(/^\[agent:review-done\]\s*(.*)/s);
  return m ? { type: 'review-done', body: m[1] } : null;
}

function parseReboot(cleaned) {
  const m = cleaned.match(/^\[agent:reboot\]\s*(.*)/s);
  return m ? { type: 'reboot', body: m[1] } : null;
}

function parsePermit(cleaned) {
  const m = cleaned.match(/^\[agent:permit\s+([^\s\]]+)\s+([^\s\]]+)\s+(allow|deny)\]\s*$/);
  return m ? { type: 'permit', seat: m[1], id: m[2], choice: m[3] } : null;
}

const REVIEWER_TOKEN_RE = /^reviewer:(.+)$/;

function reviewerToken(argToks) {
  for (const t of argToks) {
    const m = REVIEWER_TOKEN_RE.exec(t);
    if (m) return m[1];
  }
  return null;
}

const DONE_TOKEN_RE = /^done:/i;

function doneToken(argToks) {
  const vals = argToks.filter((t) => DONE_TOKEN_RE.test(t)).map((t) => t.slice('done:'.length));
  return vals.length ? { done: vals[0], ...(vals.length > 1 ? { doneRepeated: true } : {}) } : {};
}

function parseTask(cleaned) {
  const m = cleaned.match(/^\[agent:task\s+(add|assign|start|done|reject|respec|cancel|accept|park|verify|unhold|retry|list)\b([^\]]*)\]\s*(.*)/s);
  if (!m) return null;
  const sub = m[1];
  const argToks = m[2].trim().split(/\s+/).filter(Boolean);
  const body = m[3];
  if (sub === 'add') {
    // `park` and `start` are MODIFIERS filtered out of the positionals, never
    // `who`. Taking argToks[0] as the assignee would read `add park hand` as a
    // ticket for a seat named "park" and drop the role — a silent misfile, since
    // an unresolvable assignee is rejected but "park" could be a real seat.
    // Position-free because every order reads naturally; the cost is that a seat
    // literally named `park` or `start` is unaddressable here and needs `assign`.
    const park = argToks.includes('park');
    const start = argToks.includes('start');
    const dup = argToks.includes('dup');
    const staging = argToks.includes('staging');
    const reviewer = reviewerToken(argToks);
    const rest = argToks.filter((t) => t !== 'park' && t !== 'start' && t !== 'dup' && t !== 'staging' && !DONE_TOKEN_RE.test(t) && !REVIEWER_TOKEN_RE.test(t));
    return { type: 'task', sub, who: rest[0] || null, id: null, park, start, dup, ...(staging ? { staging: true } : {}), ...doneToken(argToks), reviewer, body };
  }
  if (sub === 'assign') return { type: 'task', sub, id: argToks[0] || null, who: argToks[1] || null, body: '' };
  if (sub === 'list') return { type: 'task', sub, id: null, who: null, filter: argToks[0] || null, body: '' };
  if (sub === 'start') {
    const reviewer = reviewerToken(argToks);
    const rest = argToks.filter((t) => !REVIEWER_TOKEN_RE.test(t));
    return { type: 'task', sub, id: rest[0] || null, who: null, reviewer, body: '' };
  }
  if (sub === 'verify' && argToks[1] === 'home') return { type: 'task', sub, id: argToks[0] || null, who: null, home: true, body };
  if (sub === 'park' || sub === 'verify' || sub === 'retry') return { type: 'task', sub, id: argToks[0] || null, who: null, body: '' };
  if (sub === 'done') {
    const tok = argToks[0] || null;
    const at = tok ? tok.indexOf('@') : -1;
    const words = argToks.slice(1);
    const extra = words.find((t) => t !== 'now');
    const rest = { ...(words.includes('now') ? { now: true } : {}), ...(extra ? { extra } : {}), body };
    if (at > 0 && AGENT_NAME_RE.test(tok.slice(at + 1))) {
      return { type: 'task', sub, id: tok.slice(0, at), who: null, board: tok.slice(at + 1), ...rest };
    }
    return { type: 'task', sub, id: tok, who: null, board: null, ...rest };
  }
  return { type: 'task', sub, id: argToks[0] || null, who: null, body };
}

function parseTeamCreate(cleaned) {
  const m = cleaned.match(/^\[agent:team\s+create\b([^\]]*)\]\s*(.*)/s);
  if (!m) return null;
  const argStr = m[1];
  const rootM = argStr.match(/(?:^|\s)root:(\S+)/);
  const leadM = argStr.match(/\blead:(\S+)/);
  const modeM = argStr.match(/\bmode:(\S+)/);
  const kitM = argStr.match(/\bkit:(\S+)/);
  const shareM = argStr.match(/\bshare-root:(\S*)/);
  const doneM = argStr.match(/\bdone:(\S+)/);
  const positional = argStr.trim().split(/\s+/).filter((t) => t && !/^[\w-]+:/.test(t));
  return {
    type: 'team-create',
    name: positional[0] || null,
    root: rootM ? rootM[1] : null,
    lead: leadM ? leadM[1] : null,
    mode: modeM ? modeM[1] : null,
    kit: kitM ? kitM[1] : null,
    ...(doneM ? { done: doneM[1] } : {}),
    ...(shareM ? (shareM[1] === 'yes' ? { shareRoot: true } : { shareRootError: `share-root:${shareM[1]} — the only accepted value is share-root:yes` }) : {}),
    body: m[2],
  };
}

const RUNNER_ENV_TOKENS = [['hand-env', 'handEnv'], ['verify-env', 'verifyEnv'], ['merge-env', 'mergeEnv']];

function parseTeamRunner(argStr, positional, body = '') {
  const tokens = argStr.trim().split(/\s+/);
  const flag = (k) => { const t = tokens.find((x) => x.startsWith(`${k}:`) && x.length > k.length + 1); return t ? t.slice(k.length + 1) : null; };
  const runTs = tokens.filter((t) => t.startsWith('run:'));
  const envs = {};
  for (const [tok, key] of RUNNER_ENV_TOKENS) {
    const vals = tokens.filter((t) => t.startsWith(`${tok}:`)).map((t) => t.slice(tok.length + 1));
    if (vals.length) envs[key] = vals;
  }
  const queueTs = tokens.filter((t) => t.startsWith('queue:'));
  const exclusiveTs = tokens.filter((t) => t.startsWith('exclusive:'));
  const archTs = tokens.filter((t) => t.startsWith('arch:'));
  const fallback = flag('fallback');
  if (positional[0] === 'lane') {
    const off = positional[2] === 'off';
    return { type: 'team', sub: 'runner', value: 'lane', lane: positional[1] || null, ...(off ? { laneOff: true } : {}), laneExtra: positional.slice(off ? 3 : 2), ...(runTs.length ? { run: runTs[0].slice('run:'.length) } : {}), ...(runTs.length > 1 ? { runRepeated: true } : {}), laneEnv: tokens.filter((t) => t.startsWith('env:')).map((t) => t.slice('env:'.length)), laneOther: tokens.filter((t) => /^[\w-]+:/.test(t) && !t.startsWith('run:') && !t.startsWith('env:')), argv: String(body).split('\n')[0].trim().split(/\s+/).filter(Boolean), body: '' };
  }
  if (positional[0] === 'share') {
    return { type: 'team', sub: 'runner', value: 'share', share: positional[1] || null, shareVersion: positional[2] || null, shareExtra: [...positional.slice(3), ...tokens.filter((t) => /^[\w-]+:/.test(t))], body: '' };
  }
  return { type: 'team', sub: 'runner', value: positional[0] || null, hands: flag('hands'), gate: flag('gate'), ...(fallback != null ? { fallback } : {}), ...(runTs.length ? { run: runTs[0].slice('run:'.length) } : {}), ...(runTs.length > 1 ? { runRepeated: true } : {}), ...(queueTs.length ? { queue: queueTs[0].slice('queue:'.length) } : {}), ...(queueTs.length > 1 ? { queueRepeated: true } : {}), ...(exclusiveTs.length ? { exclusive: exclusiveTs[0].slice('exclusive:'.length) } : {}), ...(exclusiveTs.length > 1 ? { exclusiveRepeated: true } : {}), ...(archTs.length ? { arch: archTs[0].slice('arch:'.length) } : {}), ...(archTs.length > 1 ? { archRepeated: true } : {}), ...envs, ...(positional[0] === 'add' || positional[0] === 'rm' ? { target: positional[1] || null } : {}), ...(positional[1] === 'restore' && !['off', 'drop', 'add', 'rm'].includes(positional[0]) ? { restore: true } : {}), body: '' };
}

function parseTeam(cleaned) {
  const m = cleaned.match(/^\[agent:team\s+(role-add|role-set|role-rm|role-rename|watchdog|gather|set-lead|bind|unbind|roster|template-save|template-rm|prompt-save|prompt-rm|sandbox|box|trunk|staging|test-roots|union-paths|regen-paths|done|merge-lane|merge-batch|worktrees|hands|runner|exec-grant|exec-revoke|exec-list|fresh)\b([^\]]*)\]\s*(.*)/s);
  if (!m) return null;
  const sub = m[1];
  const argStr = m[2];
  const body = m[3];
  const promptM = argStr.match(/\bprompt:(\S+)/);
  const templateM = argStr.match(/\btemplate:(\S+)/);
  const dispatchM = argStr.match(/\bdispatch:(\S+)/);
  const cwdM = argStr.match(/\bcwd:(\S+)/);
  const modelM = argStr.match(/\bmodel:(\S+)/);
  const accountM = argStr.match(/\baccount:(\S+)/);
  const effortM = argStr.match(/\beffort:(\S+)/);
  const idleClearM = argStr.match(/\bidle-clear:(\S+)/);
  const positional = argStr.trim().split(/\s+/).filter((t) => t && !/^[\w-]+:/.test(t));
  if (sub === 'role-add' || sub === 'role-set') {
    return { type: 'team', sub, name: positional[0] || null, prompt: promptM ? promptM[1] : null, template: templateM ? templateM[1] : null, dispatch: dispatchM ? dispatchM[1] : null, cwd: cwdM ? cwdM[1] : null, model: modelM ? modelM[1] : null, account: accountM ? accountM[1] : null, effort: effortM ? effortM[1] : null, idleClear: idleClearM ? idleClearM[1] : null, body };
  }
  if (sub === 'role-rm' || sub === 'set-lead' || sub === 'unbind') return { type: 'team', sub, name: positional[0] || null, body: '' };
  if (sub === 'bind') return { type: 'team', sub, name: positional[0] || null, role: positional[1] || null, body: '' };
  if (sub === 'roster') return { type: 'team', sub, body: '' };
  if (sub === 'trunk' || sub === 'staging') return { type: 'team', sub, branch: positional[0] || null, body: '' };
  if (sub === 'test-roots') return { type: 'team', sub, roots: argStr.trim().split(/\s+/).filter(Boolean), body: '' };
  if (sub === 'union-paths') return { type: 'team', sub, paths: argStr.trim().split(/\s+/).filter(Boolean), body: '' };
  if (sub === 'regen-paths') return { type: 'team', sub, paths: argStr.trim().split(/\s+/).filter(Boolean), body: '' };
  if (sub === 'done') return { type: 'team', sub, mode: positional[0] || null, body: '' };
  if (sub === 'merge-lane' || sub === 'merge-batch') return { type: 'team', sub, value: positional[0] || null, body: '' };
  if (sub === 'worktrees') return { type: 'team', sub, value: positional[0] || null, body: '' };
  if (sub === 'hands') return { type: 'team', sub, value: positional[0] || null, body: '' };
  if (sub === 'runner') return parseTeamRunner(argStr, positional, body);
  if (sub === 'role-rename') return { type: 'team', sub, name: positional[0] || null, to: positional[1] || null, body: '' };
  if (sub === 'exec-grant' || sub === 'exec-revoke') return { type: 'team', sub, name: positional[0] || null, id: positional[1] || null, body: '' };
  if (sub === 'exec-list') return { type: 'team', sub, body: '' };
  if (sub === 'fresh') return { type: 'team', sub, name: positional[0] || null, body: '' };
  if (sub === 'gather') return { type: 'team', sub, dry: positional[0] === 'dry', body: '' };
  if (sub === 'template-save') return { type: 'team', sub, stem: positional[0] || null, body };
  if (sub === 'template-rm') return { type: 'team', sub, stem: positional[0] || null, body: '' };
  if (sub === 'prompt-save') return { type: 'team', sub, kind: positional[0] || null, stem: positional[1] || null, body };
  if (sub === 'prompt-rm') return { type: 'team', sub, kind: positional[0] || null, stem: positional[1] || null, body: '' };
  if (sub === 'box') {
    const action = positional[0] || 'show';
    const fileM = action === 'set' ? argStr.match(/\bfile:(\S+)/) : null;
    return { type: 'team', sub, action, ...(fileM ? { file: fileM[1] } : {}), body: action === 'set' ? body : '' };
  }
  if (sub === 'sandbox') {
    const refM = argStr.match(/\bref:(\S+)/);
    const action = positional[0] || 'up';
    if (action === 'port') {
      const protoM = argStr.match(/\bproto:(\S+)/);
      const words = argStr.trim().split(/\s+/).filter((t) => t && !/^[a-z]\w*:/i.test(t));
      return { type: 'team', sub, action, ref: refM ? refM[1] : null, op: words[1] || null, spec: words[2] || null, proto: protoM ? protoM[1] : null, label: words.slice(3).join(' ') || null, body: '' };
    }
    if (action === 'bootstrap') {
      const words = argStr.trim().split(/\s+/).filter((t) => t && !/^[a-z]\w*:/i.test(t));
      const op = words[1] || null;
      return { type: 'team', sub, action, ref: refM ? refM[1] : null, op, field: words[2] || null, packages: op === 'packages' ? words.slice(2) : [], body };
    }
    return { type: 'team', sub, action, ref: refM ? refM[1] : null, body: '' };
  }
  const ms = positional[0] != null ? Number(positional[0]) : null;
  return { type: 'team', sub, ms: Number.isFinite(ms) ? ms : null, body: '' };
}

function parseSpawn(cleaned) {
  const m = cleaned.match(/^\[agent:spawn\s+(.+)\]\s*$/);
  if (!m) return null;
  const argstr = m[1];
  const nameM = argstr.match(/\bname:(\S+)/);
  const cwdM = argstr.match(/\bcwd:(\S+)/);
  const tplM = argstr.match(/\btemplate:(\S+)/);
  const wtM = argstr.match(/\bworktree:(\S+)/);
  return {
    type: 'spawn',
    name: nameM ? nameM[1] : null,
    cwd: cwdM ? cwdM[1] : null,
    template: tplM ? tplM[1] : null,
    worktree: wtM ? wtM[1] : null,
  };
}

const NONE = () => 'none';
const GREEDY = () => 'greedy';

const TEAM_ROLE_KV_KEYS = ['prompt', 'template', 'dispatch', 'cwd', 'model', 'account', 'effort', 'idleClear'];

function teamBodyMode(intent) {
  if (intent.sub === 'template-save' || intent.sub === 'prompt-save') return 'greedy';
  if (intent.sub === 'box' && intent.action === 'set') return intent.file != null && !(intent.body || '').trim() ? 'none' : 'greedy';
  if (intent.sub === 'sandbox' && intent.action === 'bootstrap' && (intent.op === 'setup' || intent.op === 'start')) return 'greedy';
  if (intent.sub === 'role-add' || intent.sub === 'role-set') {
    const carriesKv = TEAM_ROLE_KV_KEYS.some((k) => intent[k] != null);
    return carriesKv && !(intent.body || '').trim() ? 'none' : 'greedy';
  }
  return 'none';
}

const TERM_EXEC_TOOL = Object.freeze({
  name: 'term_exec',
  description: "Run one command in this seat's operator-visible terminal tab and return its exit code and output. Main agent only: a subagent's call is refused — return and let the seat's main agent run it. Waits up to 120 s; the result is the `[terminal]` line, `exit N`, then the last 40 lines / 4000 chars of output. A result saying `still running after 120s. NOT cancelled` means the command is still going and its output will arrive in the main conversation when it ends: end your turn, do not run it again. A refusal (busy, pending, a bad character) comes back as text and fails the same way on retry.",
  inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false },
  logKeys: [],
  toIntent(args) {
    const a = args == null ? {} : args;
    const extra = Object.keys(a).find((k) => k !== 'command');
    if (extra) throw new Error(`unknown argument: ${extra} (use command)`);
    if (typeof a.command !== 'string' || !a.command.trim()) throw new Error('command must be a non-empty string');
    if (/[\r\n]/.test(a.command)) throw new Error('command must be one line');
    return `[agent:term exec] ${a.command.trim()}`;
  },
});

const TERM_READ_TOOL = Object.freeze({
  name: 'term_read',
  description: "Read this seat's own terminal tab's scrollback as plain text: give tail (last N lines, default 50, max 400) or grep (a regex; the last 50 matching lines, each prefixed L<n> counting from the end, L1 = most recent), not both. Main agent only: a subagent's call is refused. The result is capped at 16 KB and says when it was truncated; with no terminal tab open it is refused.",
  inputSchema: { type: 'object', properties: { tail: { type: 'number' }, grep: { type: 'string' } }, additionalProperties: false },
  logKeys: [],
  toIntent(args) {
    const a = args == null ? {} : args;
    const extra = Object.keys(a).find((k) => k !== 'tail' && k !== 'grep');
    if (extra) throw new Error(`unknown argument: ${extra} (use tail or grep)`);
    if (a.tail != null && a.grep != null) throw new Error('give tail or grep, not both');
    if (a.grep != null) {
      if (typeof a.grep !== 'string' || !a.grep.trim()) throw new Error('grep must be a non-empty string');
      if (/[\r\n]/.test(a.grep)) throw new Error('grep must be one line');
      return `[agent:term read] grep ${a.grep.trim()}`;
    }
    if (a.tail != null) {
      if (!Number.isInteger(a.tail)) throw new Error('tail must be a whole number');
      return `[agent:term read] tail ${a.tail}`;
    }
    return '[agent:term read]';
  },
});

const CONTEXT_STATUS_TOOL = Object.freeze({
  name: 'context_status',
  description: "This seat's context use from the CLI's last measurement, as JSON: used_tokens, window (the window Clodex uses for warnings and `remind on context`), window_source (cli, table or unknown), used_percentage of that window (both null with the window when it is unknown), model, measured_at, age_s, and stale: true when the figure is over 10 minutes old. {\"known\": false} when nothing has been measured yet.",
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  logKeys: [],
  anyCaller: true,
  toIntent(args) {
    const extra = Object.keys(args == null ? {} : args)[0];
    if (extra) throw new Error(`unknown argument: ${extra} (context_status takes none)`);
    return '[agent:context status]';
  },
});

const DM_TOOL = Object.freeze({
  name: 'dm',
  description: 'Subagents only: send a direct message to another Clodex seat on this host as yourself. The recipient sees you as <seat>/<name> and can reply to that name. Local seats only, never urgent, at most 10 per minute; a refusal comes back as text and will not succeed on retry. A main agent should write the [agent:dm <seat>] intent in its reply instead; a main call is still delivered, once, with a reminder.',
  inputSchema: { type: 'object', properties: { to: { type: 'string', description: 'the seat name' }, target: { type: 'string', description: 'another name for to' }, body: { type: 'string' } }, required: ['body'], additionalProperties: false },
  logKeys: ['to', 'target'],
  subagentOk: true,
  subagentOnly: true,
  brief: 'To message another Clodex seat use the `dm` MCP tool (to, body); replies arrive as notes after your next tool call, prefixed [dm <nonce> from <seat>].',
  toIntent(args) {
    const a = args == null ? {} : args;
    const extra = Object.keys(a).find((k) => k !== 'to' && k !== 'target' && k !== 'body');
    if (extra) throw new Error(`unknown argument: ${extra} (use to, body)`);
    if (a.to !== undefined && a.target !== undefined && a.to !== a.target) throw new Error(`to and target differ (to: ${JSON.stringify(a.to).slice(0, 64)}, target: ${JSON.stringify(a.target).slice(0, 64)}); give one`);
    const to = a.to === undefined ? a.target : a.to;
    if (typeof to !== 'string' || !/^[A-Za-z0-9@._/-]{1,200}$/.test(to)) throw new Error('to must be a seat name');
    if (typeof a.body !== 'string' || !a.body.trim()) throw new Error('body must be a non-empty string');
    if (a.body.split(/\r?\n|\r/).some((l) => l.trim().startsWith('[agent:'))) throw new Error('body must not contain an [agent:…] line');
    return `[agent:dm ${to}] ${a.body.trim()}\n[agent:end]`;
  },
});

const EXEC_TOOL = Object.freeze({
  name: 'exec',
  description: "Run one of this seat's granted exec commands and return the dispatcher's reply in this turn. Prefer it over the [agent:exec] intent when you need the answer before you continue — a clodexctl read, a status check, a short run's output; the intent is for a run whose result may wake you later. Main agent only: a subagent's call is refused. `payload` is the command's JSON object (omit it or pass {} for a command with no fields); the same grant and schema checks as the intent run, and a refusal names the commands this seat is granted. The reply is the `[agent:exec]` line the intent would have delivered. A reply that is a JSON object with \"status\":\"started\" means the run is detached (ceiling over a minute): its status lines and result arrive in your main conversation, so end your turn and never run it again. Waits up to 70 s; a reply starting `outcome-unknown` is not a failure — the command was not cancelled and its reply still arrives in your main conversation; do not retry.",
  inputSchema: { type: 'object', properties: { command: { type: 'string' }, payload: { type: 'object' } }, required: ['command'], additionalProperties: false },
  logKeys: ['command'],
  toIntent(args) {
    const a = args == null ? {} : args;
    const extra = Object.keys(a).find((k) => k !== 'command' && k !== 'payload');
    if (extra) throw new Error(`unknown argument: ${extra} (use command, payload)`);
    if (!isFilenameToken(a.command)) throw new Error('command must be an exec command id ([A-Za-z0-9._-]{1,64}, no leading dot)');
    const p = a.payload === undefined ? {} : a.payload;
    if (p === null || typeof p !== 'object' || Array.isArray(p)) throw new Error('payload must be a JSON object ({} for a command with no fields)');
    let json;
    try { json = JSON.stringify(p); } catch { json = undefined; }
    if (typeof json !== 'string') throw new Error('payload must be plain JSON');
    return `[agent:exec ${a.command}] ${json}`;
  },
});

const EXEC_REFUSED_RE = /^\[agent:exec\] \S+: (not granted to this seat|invalid command id|no such registered command|registry read failed|malformed registry entry|refused: |payload(: | too large|[.[])|ctl: (?!run failed)|ctl is not enabled)/;
const EXEC_ERROR_RE = /^\[agent:exec\] \S+: (run #\d+ |ctl: )?(run failed|spawn failed|TIMED OUT|exit \d+|killed \()/;
function classifyExecReply(line) {
  return EXEC_REFUSED_RE.test(line) ? 'refused' : EXEC_ERROR_RE.test(line) ? 'error' : defaultReplyStatus(line);
}

const CORE_ROWS = [
  { type: 'dm', parse: parseDm, bodyMode: GREEDY, classifyReply: (line) => (/^\[agent:dm\] refused: |^dm: rate limit — /.test(line) ? 'refused' : /^\[agent:dm\] NOT delivered/.test(line) ? 'error' : defaultReplyStatus(line)), tools: [DM_TOOL] },
  { type: 'sub', parse: parseSub, bodyMode: GREEDY },
  { type: 'resend', parse: parseResend, bodyMode: NONE },
  { type: 'who', parse: parseWho, bodyMode: NONE },
  { type: 'dms', parse: parseDms, bodyMode: NONE },
  { type: 'name', parse: parseName, bodyMode: NONE },
  { type: 'context', parse: parseContext, bodyMode: (i) => (i.sub === 'compact' || i.sub === 'reload' || i.sub === 'clear' ? 'greedy' : 'none'), tools: [CONTEXT_STATUS_TOOL] },
  { type: 'scratch', parse: parseScratch, bodyMode: (i) => (i.sub === 'end' || (i.sub === 'begin' && i.body) ? 'greedy' : 'none') },
  { type: 'probe', parse: parseProbe, bodyMode: (i) => (i.sub === 'begin' || i.sub === 'end' ? 'greedy' : 'none') },
  { type: 'memory', parse: parseMemory, bodyMode: (i) => (i.sub === 'remember' ? 'greedy' : 'none') },
  { type: 'profile', parse: parseProfile, bodyMode: (i) => (i.sub === 'set' ? 'greedy' : 'none') },
  { type: 'file', parse: parseFile, bodyMode: NONE },
  // Line-scoped, unlike every other body-carrying row here: the command is
  // whatever follows the bracket on THAT line and nothing after it. Greedy
  // capture (how this shipped) could only ever swallow the agent's next lines
  // into the command, and vetTermCommand rejects any body with a newline — so
  // prose written under a correct command turned it into a refusal instead of
  // running it. A body that must survive vetting cannot span lines, which is
  // what makes this row different from dm/memory/task.
  { type: 'term', parse: parseTerm, bodyMode: NONE, classifyReply: (line) => (/^\[agent:term\] /.test(line) ? 'refused' : 'ok'), tools: [TERM_EXEC_TOOL, TERM_READ_TOOL] },
  { type: 'exec', parse: parseExec, bodyMode: () => 'json', classifyReply: classifyExecReply, tools: [EXEC_TOOL] },
  { type: 'ctl', parse: parseCtl, bodyMode: NONE },
  { type: 'remind', parse: parseRemind, bodyMode: (i) => (/^(list|cancel)\b/i.test(i.spec) ? 'none' : 'greedy') },
  { type: 'shout', parse: parseShout, bodyMode: (i) => (i.sub === 'list' || i.sub === 'resolve' ? 'none' : 'greedy') },
  { type: 'team-review', parse: parseTeamReview, bodyMode: GREEDY },
  { type: 'review-done', parse: parseReviewDone, bodyMode: GREEDY },
  { type: 'reboot', parse: parseReboot, bodyMode: NONE },
  { type: 'task', parse: parseTask, bodyMode: (i) => (i.sub === 'add' || i.sub === 'done' || i.sub === 'reject' || i.sub === 'respec' || i.sub === 'cancel' || i.sub === 'accept' || i.sub === 'unhold' || (i.sub === 'verify' && i.home) ? 'greedy' : 'none') },
  { type: 'permit', parse: parsePermit, bodyMode: NONE },
  { type: 'team-create', parse: parseTeamCreate, bodyMode: GREEDY },
  { type: 'team', parse: parseTeam, bodyMode: teamBodyMode },
  { type: 'spawn', parse: parseSpawn, bodyMode: NONE },
].map((r) => Object.freeze({
  ...r,
  gateable: GATEABLE_INTENTS.some((i) => i.type === r.type),
  privileged: PRIVILEGED_INTENTS.has(r.type),
  label: (GATEABLE_INTENTS.find((i) => i.type === r.type) || {}).label || null,
// NULL for every core row on purpose: ipc-prompt.js owns the core grammar
// lines and its order is independent of GATEABLE_INTENTS. Filling this in
// would duplicate the bytes IPC_PROMPT is pinned on.
  promptLines: null,
  handler: null,
  source: 'core',
}));

const CORE_VALID_INTENT_NAMES = CORE_ROWS.map((r) => (r.type === 'team-create' ? 'team create' : r.type));

function bodyRunsToTurnEnd(intent) {
  return !!intent && intent.type === 'task' && intent.sub === 'done';
}

const CORE_TYPES = new Set(CORE_ROWS.map((r) => r.type));

// Verbs a plugin may never claim. The core set, plus the three the scanner
// shell owns structurally (`end`/`escape`) or synthesizes (`unknown`) — a
// plugin that shadowed any of them could silently eat body terminators,
// escapes, or the near-miss bounce.
const RESERVED_TYPES = new Set([...CORE_TYPES, 'end', 'escape', 'unknown']);

const PLUGIN_VERB_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;


// Module-level, deliberately: `parseIntent` and `_extractIntents` read this
// list from three different feeds (jsonl, wire, bash PTY) without any of them
// holding a registry reference. Registration mutates the ONE list all three
// read, so "registered on one feed only" cannot be expressed.
const pluginRows = [];

const TOOL_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const LOG_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;

function plainSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return false;
  if (Object.getPrototypeOf(schema) !== Object.prototype || schema.type !== 'object') return false;
  try { JSON.parse(JSON.stringify(schema)); } catch { return false; }
  return true;
}

function validateTools(spec, type, src) {
  if (spec.tools == null) return [];
  if (!Array.isArray(spec.tools)) throw new Error(`intent verb "${type}": tools must be an array`);
  const seen = new Set();
  return spec.tools.map((t, i) => {
    const tool = t && typeof t === 'object' ? t : {};
    const missing = !(typeof tool.name === 'string' && TOOL_NAME_RE.test(tool.name)) ? 'name'
      : !(typeof tool.description === 'string' && tool.description) ? 'description'
        : !plainSchema(tool.inputSchema) ? 'inputSchema'
          : !(tool.logKeys == null || (Array.isArray(tool.logKeys) && tool.logKeys.length <= 4 && tool.logKeys.every((k) => typeof k === 'string' && LOG_KEY_RE.test(k)))) ? 'logKeys'
          : typeof tool.toIntent !== 'function' ? 'toIntent' : null;
    if (missing) throw new Error(`intent verb "${type}": tool ${i} needs a ${missing}`);
    const holder = seen.has(tool.name) ? { source: src } : CORE_ROWS.find((r) => Array.isArray(r.tools) && r.tools.some((x) => x.name === tool.name))
      || pluginRows.find((r) => r.tools.some((x) => x.name === tool.name));
    if (holder) {
      const err = new Error(`tool "${tool.name}" is already registered by plugin "${holder.source}"`);
      err.code = 'ETOOLTAKEN';
      err.tool = tool.name;
      err.heldBy = holder.source;
      throw err;
    }
    seen.add(tool.name);
    return tool;
  });
}

function registerIntent(spec, source, opts = {}) {
  const src = String(source || '').trim();
  if (!src) throw new Error('intent registration requires a source plugin id');
  const type = String((spec && (spec.verb || spec.type)) || '');
  if (!PLUGIN_VERB_RE.test(type)) throw new Error(`invalid intent verb: ${JSON.stringify(type)}`);
  if (RESERVED_TYPES.has(type)) throw new Error(`intent verb "${type}" is reserved by core`);
// `code`/`heldBy` are what the loader branches on to tell a taken verb from a
// broken plugin; the message keeps the `already registered` substring two tests pin.
  const holder = pluginRows.find((r) => r.type === type);
  if (holder) {
    const err = new Error(`intent verb "${type}" is already registered by plugin "${holder.source}"`);
    err.code = 'EVERBTAKEN';
    err.verb = type;
    err.heldBy = holder.source;
    throw err;
  }
  if (typeof spec.parse !== 'function') throw new Error(`intent verb "${type}" needs a parse function`);
  if (spec.bodyMode != null && typeof spec.bodyMode !== 'function') {
    throw new Error(`intent verb "${type}": bodyMode must be a function of the parsed intent`);
  }
  const tools = validateTools(spec, type, src);
  if (spec.subagent != null) {
    const sa = spec.subagent;
    if (typeof sa !== 'object' || typeof sa.refuse !== 'function' || typeof sa.brief !== 'string' || !sa.brief) {
      throw new Error(`intent verb "${type}": subagent needs a refuse function and a non-empty brief`);
    }
  } else if (tools.length) {
    throw new Error(`intent verb "${type}": tools need a subagent policy`);
  }
  let glyph = PLUGIN_GLYPH;
  if (spec.glyph != null) {
    if (pluginGlyphOk(spec.glyph)) glyph = spec.glyph;
    else console.warn(`intent verb "${type}": glyph ${JSON.stringify(spec.glyph)} rejected, using ${PLUGIN_GLYPH}`);
  }
  const row = Object.freeze({
    type,
    glyph,
    // Wrapped so a plugin's parse can neither throw into the scanner nor return
    // an intent claiming to be some OTHER verb (which would route into a core
    // case in _handleIntent's switch).
    parse: (cleaned) => {
      let out;
      try { out = spec.parse(cleaned); } catch { return null; }
      if (!out || typeof out !== 'object') return null;
      return { ...out, type };
    },
    bodyMode: (intent) => {
      if (!spec.bodyMode) return 'none';
      let m;
      try { m = spec.bodyMode(intent); } catch { return 'none'; }
      return m === 'greedy' || m === 'json' ? m : 'none';
    },
    gateable: true,
    privileged: true,              // FORCED (rule P1) — any manifest claim is ignored
    label: String(spec.label || `${type} (plugin: ${src})`),
    promptLines: spec.promptLines != null ? String(spec.promptLines) : null,
    handler: typeof spec.handler === 'function' ? spec.handler : null,
    replyWaitMs: (intent) => {
      let ms;
      try { ms = typeof spec.replyWaitMs === 'function' ? spec.replyWaitMs(intent) : null; } catch { ms = null; }
      return Number.isFinite(ms) && ms > 0 ? Math.min(ms, PLUGIN_REPLY_WAIT_MAX_MS) : PLUGIN_REPLY_WAIT_MS;
    },
    classifyReply: (line) => {
      let c = null;
      try { c = typeof spec.classifyReply === 'function' ? spec.classifyReply(line) : null; } catch { c = null; }
      return c === 'refused' || c === 'error' ? c : defaultReplyStatus(line);
    },
    source: src,
// Both threaded by the host at register(), never read off `spec`: a plugin that
// could declare its own scope could declare itself global, and one that could
// call itself shipped would reach every seat with no plugin list.
    scope: opts.scope === 'session' ? 'session' : DEFAULT_PLUGIN_SCOPE,
    shipped: opts.shipped === true,
    tools: Object.freeze(tools.map((t) => Object.freeze({ ...t }))),
    subagent: spec.subagent ? Object.freeze({ refuse: spec.subagent.refuse, brief: String(spec.subagent.brief) }) : null,
  });
  pluginRows.push(row);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const idx = pluginRows.indexOf(row);
    if (idx >= 0) pluginRows.splice(idx, 1);
  };
}

function unregisterSource(source) {
  for (let i = pluginRows.length - 1; i >= 0; i--) {
    if (pluginRows[i].source === source) pluginRows.splice(i, 1);
  }
}

function _resetPluginRows() {
  pluginRows.length = 0;
}

function rows() {
  return [...CORE_ROWS, ...pluginRows];
}

function rowFor(type) {
  return CORE_ROWS.find((r) => r.type === type) || pluginRows.find((r) => r.type === type) || null;
}

function pluginRowFor(type) {
  return pluginRows.find((r) => r.type === type) || null;
}

function rowVisibleTo(row, plugins) {
  if (!row) return true;
  return seatHasPlugin(row.source, plugins, row.shipped);
}

function visiblePluginRows(plugins) {
  return pluginRows.filter((r) => rowVisibleTo(r, plugins));
}


// The parse walk. Core rows first, ALWAYS — a plugin can never shadow a core
// verb even before the collision check fires.
// `raw` is the same line with the decorator prefix stripped but the ANSI
// sequences still IN it, and it is optional: every row but `term` ignores it and
// a one-argument call still parses. It exists because the shell's ANSI strip
// runs before any row sees the line, which for a verb whose body is executed
// would silently REWRITE the command rather than refuse it — see parseTerm.
function parseWithRegistry(cleaned, raw) {
  for (const r of CORE_ROWS) {
    const out = r.parse(cleaned, raw);
    if (out) return out;
  }
  for (const r of pluginRows) {
    const out = r.parse(cleaned, raw);
    if (out) return out;
  }
  return null;
}

function bodyModeFor(intent) {
  if (!intent || !intent.type) return 'none';
  const r = rowFor(intent.type);
  if (!r) return 'none';
  try { return r.bodyMode(intent) || 'none'; } catch { return 'none'; }
}

// The INTENTS-ONLY predicate; the fire gate is intentEnabledForSeat below. Core
// types delegate to intent-catalog unchanged; a PLUGIN verb is privileged by
// construction, so an absent list is a refusal, never the living all-enabled
// default. This wrapper exists because intent-catalog returns TRUE for any type
// outside its catalog ("ungateable by omission"), which for a plugin verb would
// be a retroactive grant to every seat that ever existed.
function intentEnabledFor(type, intentsList) {
  if (pluginRowFor(type)) return Array.isArray(intentsList) && intentsList.includes(type);
  return intentEnabled(type, intentsList);
}

// The fire gate, seat-aware: `intents` alone is not enough for a plugin verb,
// because a seat can hold a stale allowlist entry for a plugin it no longer has
// and every write-time prune is a place that can be forgotten.
function intentEnabledForSeat(type, entry) {
  const row = pluginRowFor(type);
  if (!row) return intentEnabled(type, entry && entry.intents);
  return seatHasPlugin(row.source, entry && entry.plugins, row.shipped)
    && Array.isArray(entry && entry.intents) && entry.intents.includes(type);
}

function subagentRefusal(intent, entry) {
  const row = intent && pluginRowFor(intent.type);
  if (!row || !row.subagent) return '';
  if (!intentEnabledForSeat(row.type, entry)) return '';
  let why;
  try { why = row.subagent.refuse(intent); } catch { return ''; }
  return why === null ? null : String(why ?? '');
}

function toolRowFor(name) {
  return rows().find((r) => Array.isArray(r.tools) && r.tools.some((t) => t.name === name)) || null;
}

function toolIntentFor(name, args) {
  const row = toolRowFor(name);
  if (!row) {
    const err = new Error(`unknown tool: ${name}`);
    err.code = 'ENOTOOL';
    throw err;
  }
  const tool = row.tools.find((t) => t.name === name);
  const text = tool.toIntent(args);
  if (typeof text !== 'string' || !(text.startsWith(`[agent:${row.type}]`) || text.startsWith(`[agent:${row.type} `))) {
    const err = new Error(`tool "${name}" emitted a foreign intent`);
    err.code = 'EFOREIGN';
    throw err;
  }
  return { row, text };
}

function subagentCatalogFor(entry) {
  const core = CORE_ROWS.filter((r) => Array.isArray(r.tools) && r.tools.length && intentEnabledForSeat(r.type, entry));
  const plugin = pluginRows.filter((r) => r.tools.length && r.subagent && intentEnabledForSeat(r.type, entry));
  return {
    tools: [...core, ...plugin].flatMap((r) => r.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, logKeys: t.logKeys || [] }))),
    briefs: [...core.flatMap((r) => r.tools.map((t) => t.brief).filter(Boolean)), ...plugin.map((r) => r.subagent.brief)],
  };
}

function defaultReplyStatus(line) {
  return REPLY_ERROR_RE.test(String(line || '')) ? 'error' : 'ok';
}

function classifyReplyLine(type, line) {
  const row = rowFor(type);
  return row && row.classifyReply ? row.classifyReply(line) : defaultReplyStatus(line);
}

function subagentAllows(intent, entry) {
  return subagentRefusal(intent, entry) === null;
}

// The write-time half: drop from a seat's allowlist and grants everything owned
// by a plugin the seat does not have. A null `intents` needs no prune — a plugin
// row is enabled only by explicit inclusion in an array, never by the
// all-enabled default.
function pruneForPlugins(entry, pluginsList) {
  const src = entry || {};
  const intents = Array.isArray(src.intents)
    ? src.intents.filter((t) => {
      const row = pluginRowFor(t);
      return !row || seatHasPlugin(row.source, pluginsList, row.shipped);
    })
    : null;
  const pluginGrants = Array.isArray(src.pluginGrants)
    ? src.pluginGrants.filter((g) => {
      const at = String(g).indexOf(':');
      if (at <= 0) return false;
      const id = String(g).slice(0, at);
      // The same `!row` exemption the verbs half applies: a QUARANTINED plugin is
      // rowless AND absent from the catalog snapshot every editor saves, so
      // pruning against that snapshot would revoke its grants irreversibly.
      const row = pluginRows.find((r) => r.source === id);
      if (!row) return true;
      return seatHasPlugin(id, pluginsList, row.shipped);
    })
    : null;
  return { intents, pluginGrants };
}

// withoutPrivilegedIntents filters against PRIVILEGED_INTENTS, a Set that never
// learns plugin verbs, so it silently passes them through. Every agent-initiated
// or over-the-wire writer of `intents` MUST call this wrapper, never the catalog's.
function withoutPrivilegedIntentsFor(intentsList) {
  if (!Array.isArray(intentsList)) return intentsList;
  return withoutPrivilegedIntents(intentsList).filter((t) => !pluginRowFor(t));
}

// GATEABLE_INTENTS in ITS order (which owns checklist row order), then plugin
// rows in registration order — the existing checklist stays byte-identical and
// simply grows a plugin tail.
function catalogRows(plugins) {
  return [
    ...GATEABLE_INTENTS.map((i) => ({ type: i.type, label: i.label, privileged: PRIVILEGED_INTENTS.has(i.type), source: 'core' })),
    ...visiblePluginRows(plugins).map((r) => ({ type: r.type, label: r.label, privileged: true, source: r.source })),
  ];
}

// If any plugin verb is checked the result MUST be an explicit array: an absent
// allowlist reads as "privileged off" and would silently drop the grant.
function allowlistFromChecked(checkedTypes) {
  const checked = new Set(checkedTypes);
  const pluginChecked = pluginRows.filter((r) => checked.has(r.type)).map((r) => r.type);
  const core = intentsAllowlistFromChecked(checkedTypes);
  if (!pluginChecked.length) return core;
  const coreEnabled = Array.isArray(core) ? core : [LIVING_MARK];
  return [...coreEnabled, ...pluginChecked];
}

// Two filters, not one, and the seat filter is the OUTER of the two: a verb left
// in a stale `intents` array must still contribute no grammar line to a seat
// that does not have its plugin. Collapsing them makes that depend on which
// stale list wins.
function pluginGrammarLines(intentsList, plugins) {
  return visiblePluginRows(plugins)
    .filter((r) => r.promptLines && intentEnabledFor(r.type, intentsList))
    .map((r) => r.promptLines);
}

// Feeds the near-miss bounce, which is user-visible text: naming a verb here
// that the seat cannot see would advertise a plugin's existence to exactly the
// agents it is meant to be invisible to.
function validIntentNames(plugins) {
  return [...CORE_VALID_INTENT_NAMES, ...visiblePluginRows(plugins).map((r) => r.type), 'end'];
}

module.exports = {
  CORE_ROWS,
  parseTeamRunner,
  RUNNER_ENV_TOKENS,
  CORE_TYPES,
  RESERVED_TYPES,
  PLUGIN_VERB_RE,
  CORE_VALID_INTENT_NAMES,
  registerIntent,
  unregisterSource,
  rows,
  rowFor,
  pluginRowFor,
  rowVisibleTo,
  visiblePluginRows,
  parseWithRegistry,
  bodyModeFor,
  bodyRunsToTurnEnd,
  intentEnabledFor,
  intentEnabledForSeat,
  subagentAllows,
  subagentRefusal,
  classifyReplyLine,
  PLUGIN_REPLY_WAIT_MS,
  PLUGIN_REPLY_WAIT_MAX_MS,
  toolRowFor,
  toolIntentFor,
  TERM_EXEC_TOOL,
  TERM_READ_TOOL,
  CONTEXT_STATUS_TOOL,
  DM_TOOL,
  EXEC_TOOL,
  DM_REF_RE,
  subagentCatalogFor,
  pruneForPlugins,
  withoutPrivilegedIntentsFor,
  catalogRows,
  allowlistFromChecked,
  pluginGrammarLines,
  validIntentNames,
  _resetPluginRows,
};
