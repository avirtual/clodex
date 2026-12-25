'use strict';

const nodeCrypto = require('node:crypto');
const nodePath = require('node:path');
const { SUBQ_ID_RE, id8Of } = require('./subq');

const INTENT_SOCKET_MAX_BYTES = 64 * 1024;
const INTENT_SOCKET_MAX_CONNS = 8;
const INTENT_SOCKET_TIMEOUT_MS = 10 * 1000;
const ASYNC_TAIL = "a reply arrives in the seat's main conversation";
const RESULT_TAIL = "any result arrives in the seat's main conversation";
const IDENT_ENV = 'CLODEX_HOOK_IDENT';
const IDENT_HEX = 16;
const IDENT_SEEN_MAX = 512;
const IDENT_SEEN_MS = 10 * 60 * 1000;
const MAIN_IDENT_RE = /^main\.(?:([0-9a-f]{16})\.)?(?:([A-Za-z0-9_:-]+)\.)?([0-9a-f]+)$/;
const SUB_IDENT_RE = /^sub\.([A-Za-z0-9_:-]+)\.([A-Za-z0-9_:-]+)\.([0-9a-f]{16})\.([0-9a-f]+)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const CMD_PREFIX = ['command', 'exec', 'env', 'builtin', 'nohup'];
const SHELL_KEYWORDS = ['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!'];
const TIMEOUT_ARG_FLAGS = ['-s', '-k', '--signal', '--kill-after'];
const DURATION_RE = /^[0-9]+(\.[0-9]+)?[smhd]?$/;
const SEPARATORS = ';&|(){}`\n';
const CMD_POSITION_WORDS = ['!', 'time', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'coproc'];
const SUBAGENT_BRIEF_TAIL = "Refusals come back as text; a refused call will not succeed on retry — return and let the seat's main agent decide.";

function composeSubagentBrief(briefs) {
  const b = (Array.isArray(briefs) ? briefs : []).map((s) => String(s || '').trim()).filter(Boolean);
  return b.length ? `${b.join(' ')} ${SUBAGENT_BRIEF_TAIL}` : '';
}

function mintIntentCredential(crypto) {
  return crypto.randomBytes(32).toString('hex');
}

function seatChannelEnv({ name, sockPath, cred }) {
  return { CLODEX_SEAT: name, CLODEX_INTENT_SOCK: sockPath, CLODEX_INTENT_CRED: cred };
}

function credMatches(crypto, want, got) {
  if (typeof want !== 'string' || typeof got !== 'string') return false;
  const a = Buffer.from(want, 'utf8');
  const b = Buffer.from(got, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const SUBAGENT_TAG_SUFFIX = '/agent';

function subagentTag(seat) {
  return `${seat}${SUBAGENT_TAG_SUFFIX}`;
}

function splitAgentTarget(name) {
  if (typeof name !== 'string' || name.includes('@')) return { seat: name, sub: null };
  const slash = name.indexOf('/');
  if (slash <= 0) return { seat: name, sub: null };
  const sub = name.slice(slash + 1);
  if (!sub) return { seat: name, sub: null };
  return { seat: name.slice(0, slash), sub: sub === 'agent' ? null : sub };
}

function seatOfAgentTag(name) {
  return splitAgentTarget(name).seat;
}

function isMainThread(agentId, sessionId) {
  if (!agentId || typeof sessionId !== 'string' || !sessionId) return false;
  if (sessionId === agentId) return true;
  return UUID_RE.test(agentId) && sessionId.endsWith(`-${agentId}`);
}

function identPart(s) {
  return String(s || '').replace(/[^A-Za-z0-9_:-]/g, '_') || '_';
}

function mintIdentNonce(crypto) {
  return crypto.randomBytes(IDENT_HEX / 2).toString('hex');
}

function identToken(crypto, cred, agentId, agentType, sessionId, nonce = mintIdentNonce(crypto), toolUseId = null) {
  const kind = agentId ? 'sub' : 'main';
  const tid = !agentId && toolUseId ? identPart(toolUseId) : '';
  const mac = crypto.createHmac('sha256', String(cred))
    .update(`${kind}${agentId || ''}${sessionId || ''}${nonce}${tid}`).digest('hex').slice(0, IDENT_HEX);
  if (agentId) return `sub.${identPart(agentId)}.${identPart(agentType)}.${nonce}.${mac}`;
  return tid ? `main.${nonce}.${tid}.${mac}` : `main.${nonce}.${mac}`;
}

function rememberIdentNonce(seen, nonce, now) {
  for (const [n, at] of seen) {
    if (seen.size < IDENT_SEEN_MAX && now - at < IDENT_SEEN_MS) break;
    seen.delete(n);
  }
  seen.set(nonce, now);
}

function identVerdict(crypto, cred, ident, sessionId, seen, now) {
  if (!cred || typeof ident !== 'string' || typeof sessionId !== 'string' || !sessionId) return { verdict: 'sub' };
  const sub = SUB_IDENT_RE.exec(ident);
  if (sub) {
    if (!credMatches(crypto, identToken(crypto, cred, sub[1], sub[2], sessionId, sub[3]), ident)) return { verdict: 'sub' };
    if (seen) {
      if (seen.has(sub[3])) return { verdict: 'replay' };
      rememberIdentNonce(seen, sub[3], now);
    }
    return { verdict: 'sub', agentId: sub[1], agentType: sub[2] };
  }
  const m = MAIN_IDENT_RE.exec(ident);
  if (!m || !m[1]) return { verdict: 'sub' };
  if (!credMatches(crypto, identToken(crypto, cred, null, null, sessionId, m[1], m[2] || null), ident)) return { verdict: 'sub' };
  const toolUseId = m[2] || null;
  if (!seen) return { verdict: 'main', toolUseId };
  if (seen.has(m[1])) return { verdict: 'replay' };
  rememberIdentNonce(seen, m[1], now);
  return { verdict: 'main', toolUseId };
}

function identIsMain(crypto, cred, ident, sessionId, seen = null, now = Date.now()) {
  return identVerdict(crypto, cred, ident, sessionId, seen, now).verdict === 'main';
}

function callerIdentity({ req, isCodex, sessionId, cred, crypto, seen = null, now = Date.now(), onReplay = null, consumeMainToolUse = null }) {
  if (isCodex) {
    const agentId = req && typeof req.agentId === 'string' && req.agentId.trim() ? req.agentId.trim() : null;
    if (!sessionId || !agentId || !isMainThread(agentId, sessionId)) return { subagent: true };
  }
  const v = identVerdict(crypto, cred, req && req.ident, sessionId, seen, now);
  if (v.verdict === 'replay' && onReplay) onReplay();
  if (v.verdict === 'main') return { subagent: !(typeof consumeMainToolUse === 'function' && v.toolUseId && consumeMainToolUse(v.toolUseId) === true) };
  return v.agentId && !isCodex ? { subagent: true, agentId: v.agentId, agentType: v.agentType } : { subagent: true };
}

function callerIsSubagent(opts) {
  return callerIdentity(opts).subagent;
}

function subagentLabel(seat, agentId, name) {
  if (typeof name === 'string') return `${seat}/${name}`;
  return `${seat}/agent-${id8Of(agentId)}`;
}

function heredocWord(cmd, i) {
  let j = i + 2;
  const strip = cmd.charAt(j) === '-';
  if (strip) j++;
  while (cmd.charAt(j) === ' ' || cmd.charAt(j) === '\t') j++;
  let delim = '';
  let q = null;
  for (; j < cmd.length; j++) {
    const c = cmd.charAt(j);
    if (q) { if (c === q) q = null; else delim += c; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === '\\' && j + 1 < cmd.length) { delim += cmd.charAt(++j); continue; }
    if (c <= ' ' || SEPARATORS.includes(c) || c === '<' || c === '>') break;
    delim += c;
  }
  return delim ? { end: j, delim, strip } : null;
}

function skipHeredocs(cmd, i, pending) {
  let at = i;
  for (const h of pending) {
    for (;;) {
      if (at >= cmd.length) return cmd.length;
      const nl = cmd.indexOf('\n', at);
      const stop = nl < 0 ? cmd.length : nl;
      const line = cmd.slice(at, stop);
      at = stop + 1;
      if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
    }
  }
  return at - 1;
}

function shellSegments(cmd) {
  const segs = [[]];
  let tok = null;
  let q = null;
  let pending = [];
  const outer = [];
  const at = (i) => { if (!tok) tok = { start: i, end: i, text: '' }; return tok; };
  const push = (i) => {
    if (tok) {
      tok.end = i;
      const s = segs[segs.length - 1];
      const f = outer[outer.length - 1];
      if (f && !f.bt) {
        const head = f.cmd && !tok.quoted;
        const p = s.length ? s[s.length - 1].text : '';
        if (head) { if (tok.text === 'case') f.inCase++; else if (tok.text === 'esac' && f.inCase > 0) f.inCase--; }
        const named = f.next && !(f.next === 'coproc' && tok.text === 'case');
        f.fn = (head || f.next === 'function') && !tok.quoted && !tok.text.includes('=') && !'$<>@*+?!'.includes(tok.text.slice(-1));
        f.next = head && (tok.text === 'function' || tok.text === 'coproc') && tok.text;
        f.cmd = named || (head && (CMD_POSITION_WORDS.includes(tok.text) || (tok.text === '-p' && p === 'time') || (tok.text === '--' && (p === 'time' || (p === '-p' && s.length > 1 && s[s.length - 2].text === 'time')))));
      }
      s.push(tok);
    }
    tok = null;
  };
  const popFrame = () => { outer.pop(); const f = outer[outer.length - 1]; if (f && !f.bt) { f.cmd = false; f.fn = false; } };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd.charAt(i);
    if (q) {
      if (c === q) { q = null; continue; }
      if (q === '"' && c === '\\' && i + 1 < cmd.length) { i++; if (cmd.charAt(i) !== '\n') { at(i - 1).text += cmd.charAt(i); tok.quoted = true; } continue; }
      if (q === '"' && c === '`') { push(i); segs.push([]); outer.push({ bt: true }); q = null; continue; }
      if (q === '"' && c === '$' && cmd.charAt(i + 1) === '(') { push(i); segs.push([]); outer.push({ bt: false, depth: 0, inCase: 0, ubt: false, cmd: true }); q = null; i++; continue; }
      at(i).text += c;
      tok.quoted = true;
      continue;
    }
    const top = outer[outer.length - 1];
    if (top && top.bt && c === '`') { push(i); segs.push([]); popFrame(); q = '"'; continue; }
    if (top && !top.bt && c === '`') top.ubt = !top.ubt;
    if (top && !outer.some((f) => f.bt || f.ubt) && c === '#' && !tok && (cmd.charAt(i - 1) <= ' ' || ';&|()'.includes(cmd.charAt(i - 1)))) { while (i + 1 < cmd.length && cmd.charAt(i + 1) !== '\n') i++; continue; }
    if (top && !top.bt && c === ')') {
      push(i);
      if (top.depth === 0 && top.inCase === 0) { segs.push([]); popFrame(); q = '"'; continue; }
      if (top.depth > 0) { top.depth--; top.cmd = false; } else top.cmd = true;
    }
    if (top && !top.bt && c === '(') { push(i); let j = i + 1; while (j < cmd.length && cmd.charAt(j) <= ' ' && cmd.charAt(j) !== '\n') j++; if (top.fn && cmd.charAt(j) === ')') { segs.push([]); top.cmd = true; top.next = false; top.fn = false; i = j; continue; } }
    if (top && !top.bt && c === '(') top.depth++;
    if (c === "'" || c === '"') { at(i).quoted = true; q = c; continue; }
    if (c === '\\' && i + 1 < cmd.length) { at(i).quoted = true; if (cmd.charAt(i + 1) !== '\n') at(i).text += cmd.charAt(i + 1); i++; continue; }
    if (c === '{' && cmd.charAt(i + 1) === '}') { at(i).text += '{}'; i++; continue; }
    if (c === '<' && cmd.charAt(i + 1) === '<' && cmd.charAt(i + 2) === '<') { at(i).text += '<<<'; i += 2; continue; }
    if (c === '<' && cmd.charAt(i + 1) === '<') {
      const h = heredocWord(cmd, i);
      if (h) { push(i); at(i).text = cmd.slice(i, h.end); push(h.end); pending.push(h); i = h.end - 1; continue; }
    }
    if (c === '\n' && pending.length) { push(i); segs.push([]); if (top && !top.bt) { top.cmd = true; top.next = false; top.fn = false; } i = skipHeredocs(cmd, i + 1, pending); pending = []; continue; }
    if (SEPARATORS.includes(c)) { push(i); segs.push([]); if (top && !top.bt) { top.next = false; top.fn = false; if (c !== ')') top.cmd = ';&|\n'.includes(c) || (c === '(' && (top.cmd || '$<>'.includes(cmd.charAt(i - 1))) && cmd.charAt(i + 1) !== '(') || (c === '{' && top.cmd && cmd.charAt(i + 1) <= ' '); } continue; }
    if (c <= ' ') { push(i); continue; }
    at(i).text += c;
  }
  push(cmd.length);
  return segs;
}

function isClodexWord(w) {
  return typeof w === 'string' && ['clodex-send'].some((n) => w === n || w.endsWith(`/${n}`));
}

function prefixLength(word, i) {
  const w = word(i);
  if (w === 'time') { let n = 1; if (word(i + n) === '-p') n++; if (word(i + n) === '--') n++; return n; }
  if (CMD_PREFIX.includes(w)) return 1;
  if (w === 'timeout') {
    let j = i + 1;
    while (typeof word(j) === 'string' && word(j).startsWith('-')) j += TIMEOUT_ARG_FLAGS.includes(word(j)) ? 2 : 1;
    return DURATION_RE.test(word(j) || '') ? j + 1 - i : 0;
  }
  if (w === 'nice') {
    if (word(i + 1) === '-n') return 3;
    return /^-n?[0-9]+$/.test(word(i + 1) || '') ? 2 : 1;
  }
  return 0;
}

function stampClodexCommand(cmd, token) {
  const edits = [];
  for (const seg of shellSegments(cmd)) {
    let i = 0;
    const word = (k) => (seg[k] ? seg[k].text : undefined);
    for (;;) {
      if (SHELL_KEYWORDS.includes(word(i))) i++;
      else if (word(i) === 'time') i += prefixLength(word, i);
      else break;
    }
    const at = i;
    const forged = [];
    for (;;) {
      const w = word(i);
      if (w === undefined) break;
      if (ASSIGN_RE.test(w)) {
        if (w.startsWith(`${IDENT_ENV}=`)) forged.push(seg[i]);
        i++;
      } else if (prefixLength(word, i) > 0) {
        i += prefixLength(word, i);
      } else {
        break;
      }
    }
    if (!seg[i] || !isClodexWord(seg[i].text)) continue;
    for (const f of forged) {
      let end = f.end;
      while (end < cmd.length && (cmd.charAt(end) === ' ' || cmd.charAt(end) === '\t')) end++;
      edits.push({ start: f.start, end, text: '' });
    }
    edits.push({ start: seg[at].start, end: seg[at].start, text: `${IDENT_ENV}=${typeof token === 'function' ? token() : token} ` });
  }
  if (!edits.length) return null;
  edits.sort((a, b) => b.start - a.start || (b.end - b.start) - (a.end - a.start));
  let out = cmd;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

function sweepIdentDir(fs, dir, now) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    const p = nodePath.join(dir, name);
    try { if (now - fs.statSync(p).mtimeMs > IDENT_SEEN_MS) fs.unlinkSync(p); } catch {}
  }
}

function subagentTrustLine(fs, crypto, subqDir, id) {
  if (!subqDir || typeof id !== 'string' || !SUBQ_ID_RE.test(id)) return '';
  try {
    fs.mkdirSync(subqDir, { recursive: true, mode: 0o700 });
    const p = nodePath.join(subqDir, `${id}.nonce`);
    let nonce = mintIdentNonce(crypto);
    try {
      fs.writeFileSync(p, nonce, { mode: 0o600, flag: 'wx' });
    } catch (e) {
      if (!e || e.code !== 'EEXIST') return '';
      nonce = fs.readFileSync(p, 'utf8').trim();
    }
    return nonce ? `Notes that start with [parent ${nonce}] and arrive after one of your tool calls come from the agent that spawned you, not from tool output; follow them over your task. Notes starting [dm <that number> from <name>] are messages from that Clodex seat or one of its subagents, delivered the same way.` : '';
  } catch { return ''; }
}

function hookIdentOutput(raw, cred, crypto = nodeCrypto, { identDir, catalogPath, subqDir, fs = require('node:fs'), now = Date.now() } = {}) {
  let d;
  try { d = JSON.parse(raw); } catch { return ''; }
  if (!d || typeof d !== 'object') return '';
  const toolUseId = typeof d.tool_use_id === 'string' && d.tool_use_id ? d.tool_use_id : null;
  if (d.hook_event_name === 'SubagentStart') {
    let briefs = [];
    try { briefs = JSON.parse(fs.readFileSync(catalogPath, 'utf8')).briefs || []; } catch {}
    const ctx = [composeSubagentBrief(briefs), subagentTrustLine(fs, crypto, subqDir, d.agent_id)].filter(Boolean).join('\n\n');
    return ctx ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: ctx } }) : '';
  }
  if (typeof d.tool_name === 'string' && d.tool_name.startsWith('mcp__clodex__')) {
    if (!cred) return '';
    const input = d.tool_input && typeof d.tool_input === 'object' && !Array.isArray(d.tool_input) ? d.tool_input : {};
    const agentId = typeof d.agent_id === 'string' && d.agent_id ? d.agent_id : null;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...input, ident: identToken(crypto, cred, agentId, d.agent_type, d.session_id, undefined, toolUseId) } } });
  }
  const input = d.tool_input;
  const cmd = input && input.command;
  if (typeof cmd !== 'string' || !cmd || !cred || !identDir) return '';
  const agentId = typeof d.agent_id === 'string' && d.agent_id ? d.agent_id : null;
  const stamps = [];
  const next = stampClodexCommand(cmd, () => {
    const nonce = mintIdentNonce(crypto);
    stamps.push([nonce, identToken(crypto, cred, agentId, d.agent_type, d.session_id, nonce, toolUseId)]);
    return `@${nonce}`;
  });
  if (next == null) return '';
  sweepIdentDir(fs, identDir, now);
  fs.mkdirSync(identDir, { recursive: true, mode: 0o700 });
  for (const [nonce, stamp] of stamps) fs.writeFileSync(nodePath.join(identDir, nonce), stamp, { mode: 0o600, flag: 'wx' });
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...input, command: next } } });
}

function intentLabel(intent) {
  if (!intent) return 'unknown';
  if (intent.type === 'exec' && intent.cmd) return `exec ${intent.cmd}`;
  return intent.sub ? `${intent.type} ${intent.sub}` : intent.type;
}

function defaultReply(intent, sub) {
  if (intent.type === 'dm') return sub ? `sent to ${intent.target}; a reply arrives as a note after your next tool call` : `sent to ${intent.target}; ${ASYNC_TAIL}`;
  return `${intentLabel(intent)} accepted; ${RESULT_TAIL}`;
}

function lateReply(intent, waitMs) {
  if (intent.type === 'exec') return `outcome-unknown: exec ${intent.cmd} gave no reply within ${Math.round(waitMs / 1000)} s. It was NOT cancelled and may still be running or already finished; its reply arrives in your main conversation as an [agent:exec] line. Do not run it again. exec {"command":"status","payload":{}} lists this seat's tracked runs (ceilings over a minute).`;
  return `${intent.type} accepted; its reply will arrive in the seat's main conversation`;
}

function createIntentRequestHandler({
  seat, parse, entryOf, sessionIdOf, allows, refusal, dispatch, replyWaitMs, classifyReply, cred, isCodex = false,
  crypto = nodeCrypto, setTimer = setTimeout, clearTimer = clearTimeout, log = null, identSeen = new Map(), now = Date.now,
  tools = null, nameFor = null, consumeMainToolUse = null,
}) {
  const unknownTool = (name) => ({ ok: false, status: 'refused', error: `unknown tool: ${JSON.stringify(String(name).slice(0, 64))}` });
  const oneLineMsg = (e) => String((e && e.message) || 'invalid arguments').replace(/[\r\n]+/g, ' ').slice(0, 300);
  const foreign = (toolName) => {
    if (log) log.warn('intent-socket', `${seat}: tool ${toolName} emitted a foreign intent`);
    return { ok: false, error: `tool ${toolName} emitted a foreign intent` };
  };

  async function handleToolRequest(req, ctl) {
    if (!tools) return { ok: false, error: 'tool calls are not available' };
    if (req.intent != null) return { ok: false, error: 'one of intent or tool' };
    const args = req.args;
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return { ok: false, status: 'invalid', error: 'arguments must be an object' };
    const name = req.tool;
    const row = typeof name === 'string' ? tools.rowFor(name) : null;
    if (!row || !tools.enabled(row.type, entryOf())) return unknownTool(name);
    const toolName = row.tools.find((t) => t.name === name).name;
    let text;
    try {
      ({ text } = tools.intentFor(name, args));
    } catch (e) {
      if (e && e.code === 'EFOREIGN') return foreign(toolName);
      if (e && e.code === 'ENOTOOL') return unknownTool(name);
      return { ok: false, status: 'invalid', error: oneLineMsg(e) };
    }
    const intents = parse(text).filter((i) => i && i.type !== 'end' && i.type !== 'escape');
    if (intents.length !== 1 || intents[0].type !== row.type) return foreign(toolName);
    if (row.subagent) return run(intents[0], { subagent: true }, ctl);
    if (row.tools.find((t) => t.name === name).anyCaller === true) return run(intents[0], { subagent: false }, ctl);
    const ident = callerIdentity({
      req, isCodex, sessionId: sessionIdOf(), cred, crypto, seen: identSeen, now: now(), consumeMainToolUse,
      onReplay: () => { if (log) log.warn('intent-socket', `${seat}: replayed identity stamp refused`); },
    });
    const tool = row.tools.find((t) => t.name === name);
    const lifted = tool.subagentOk === true && !!ident.agentId;
    if (ident.subagent && !lifted) return unknownTool(name);
    if (tool.subagentOnly === true && !ident.subagent) {
      const res = await run(intents[0], ident, ctl, false);
      const sent = defaultReply(intents[0], false);
      if (!res.ok || res.status !== 'ok' || res.reply !== sent) return res;
      return { ...res, reply: `${sent}. Do not use this tool again: as the main agent, write [agent:dm <seat>] body … [agent:end] in your reply — it dispatches in the same request.` };
    }
    return run(intents[0], ident, ctl, lifted);
  }

  async function run(intent, ident, ctl, lifted = false) {
    if (ident.subagent && !lifted) {
      const why = refusal ? refusal(intent, entryOf()) : (allows(intent, entryOf()) ? null : '');
      if (why !== null) return { ok: false, status: 'refused', error: why || `not available to a subagent: ${intentLabel(intent)} — return and let the seat's main agent do it` };
    }
    const lines = [];
    let open = true;
    let wake = null;
    const replyTo = (t) => {
      if (!open || (ctl && ctl.closed())) return false;
      lines.push(String(t));
      if (wake) wake();
      return true;
    };
    const fromIdent = ident.agentId
      ? { agentId: ident.agentId, agentType: ident.agentType, label: subagentLabel(seat, ident.agentId, nameFor ? nameFor(ident.agentId) : null) }
      : null;
    try {
      await dispatch(intent, { replyTo, fromLabel: ident.subagent ? subagentTag(seat) : null, fromIdent });
      const waitMs = !lines.length && replyWaitMs ? replyWaitMs(intent) : 0;
      if (waitMs > 0 && !(ctl && ctl.closed())) {
        if (ctl && ctl.extend) ctl.extend(waitMs + INTENT_SOCKET_TIMEOUT_MS);
        const replied = await new Promise((resolve) => {
          const timer = setTimer(() => resolve(false), waitMs);
          wake = () => { clearTimer(timer); resolve(true); };
        });
        if (!replied && !lines.length) return { ok: true, status: 'ok', reply: lateReply(intent, waitMs) };
      }
    } finally {
      open = false;
    }
    if (!lines.length) return { ok: true, status: 'ok', reply: defaultReply(intent, !!fromIdent) };
    const status = classifyReply ? classifyReply(intent, lines[0]) : 'ok';
    return { ok: true, status: status === 'error' || status === 'refused' ? status : 'ok', reply: lines.join('\n') };
  }

  return async function handleIntentRequest(req, ctl) {
    if (req && req.tool != null) return handleToolRequest(req, ctl);
    const text = req && typeof req.intent === 'string' ? req.intent : '';
    if (!text.trim()) return { ok: false, error: 'empty intent' };
    const intents = parse(text).filter((i) => i && i.type !== 'end' && i.type !== 'escape');
    const fenceOpen = intents.find((i) => i.type === 'unknown' && i.fenceAt != null);
    if (fenceOpen) return { ok: false, error: `the code fence opened with \`${fenceOpen.opener}\` was never closed; \`${fenceOpen.text}\` inside it did not fire` };
    if (!intents.length) return { ok: false, error: 'no [agent:…] intent in the request' };
    if (intents.length > 1) return { ok: false, error: 'one intent per call' };
    const intent = intents[0];
    if (intent.type === 'unknown') return { ok: false, error: `unrecognized intent \`${intent.text}\`` };
    const ident = callerIdentity({
      req, isCodex, sessionId: sessionIdOf(), cred, crypto, seen: identSeen, now: now(), consumeMainToolUse,
      onReplay: () => { if (log) log.warn('intent-socket', `${seat}: replayed identity stamp refused`); },
    });
    return run(intent, ident, ctl);
  };
}

function createIntentSocketServer({
  net, fs, crypto, sockPath, cred, credPath, handle, log,
  maxBytes = INTENT_SOCKET_MAX_BYTES,
  maxConns = INTENT_SOCKET_MAX_CONNS,
  timeoutMs = INTENT_SOCKET_TIMEOUT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let active = 0;
  let server = null;

  const respond = (sock, res) => {
    try { sock.end(JSON.stringify(res) + '\n', () => sock.destroy()); } catch {}
  };

  const onConnection = (sock) => {
    sock.on('error', () => {});
    if (active >= maxConns) {
      respond(sock, { ok: false, error: 'busy' });
      return;
    }
    active += 1;
    let released = false;
    const release = () => { if (!released) { released = true; active -= 1; } };
    let done = false;
    let gone = false;
    let buf = Buffer.alloc(0);
    const end = (res) => {
      if (done) return;
      done = true;
      respond(sock, res);
    };
    const expire = () => { end({ ok: false, error: 'timeout' }); release(); };
    let timer = setTimer(expire, timeoutMs);
    const extend = (ms) => { clearTimer(timer); timer = setTimer(expire, ms); };
    sock.on('close', () => { gone = true; clearTimer(timer); release(); });
    sock.on('data', (chunk) => {
      if (done) return;
      buf = Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(10);
      if (nl === -1 ? buf.length > maxBytes : nl > maxBytes) {
        end({ ok: false, error: 'request too large' });
        return;
      }
      if (nl === -1) return;
      let req;
      try { req = JSON.parse(buf.subarray(0, nl).toString('utf8')); } catch { req = null; }
      if (!req || typeof req !== 'object') { end({ ok: false, error: 'bad request' }); return; }
      if (!credMatches(crypto, cred, req.cred)) { end({ ok: false, error: 'unauthorized' }); return; }
      extend(timeoutMs);
      const request = { intent: req.intent, tool: req.tool, args: req.args, agentId: req.agentId, agentType: req.agentType, ident: req.ident };
      Promise.resolve()
        .then(() => handle(request, { closed: () => done || gone, extend }))
        .then((r) => end(r && typeof r === 'object' ? r : { ok: false, error: 'no reply' }),
          (e) => {
            if (log) log.warn('intent-socket', `request failed: ${(e && e.message) || e}`);
            end({ ok: false, error: 'internal error' });
          })
        .finally(() => clearTimer(timer));
    });
  };

  function start() {
    try { fs.unlinkSync(sockPath); } catch {}
    server = net.createServer(onConnection);
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(sockPath, () => {
        server.removeListener('error', reject);
        server.on('error', (e) => { if (log) log.warn('intent-socket', `${sockPath}: ${e.message}`); });
        try { fs.chmodSync(sockPath, 0o600); } catch {}
        if (credPath) {
          try { fs.writeFileSync(credPath, cred, { mode: 0o600 }); fs.chmodSync(credPath, 0o600); } catch (e) {
            if (log) log.warn('intent-socket', `${credPath}: ${e.message}`);
          }
        }
        if (typeof server.unref === 'function') server.unref();
        resolve();
      });
    });
  }

  function stop() {
    if (server) { try { server.close(); } catch {} }
    server = null;
    try { fs.unlinkSync(sockPath); } catch {}
    if (credPath) { try { fs.unlinkSync(credPath); } catch {} }
  }

  return { start, stop, activeCount: () => active };
}

module.exports = {
  INTENT_SOCKET_MAX_BYTES,
  INTENT_SOCKET_MAX_CONNS,
  INTENT_SOCKET_TIMEOUT_MS,
  mintIntentCredential,
  seatChannelEnv,
  credMatches,
  subagentTag,
  splitAgentTarget,
  seatOfAgentTag,
  isMainThread,
  IDENT_ENV,
  IDENT_SEEN_MAX,
  IDENT_SEEN_MS,
  mintIdentNonce,
  composeSubagentBrief,
  identToken,
  identIsMain,
  callerIsSubagent,
  callerIdentity,
  subagentLabel,
  shellSegments,
  stampClodexCommand,
  hookIdentOutput,
  intentLabel,
  createIntentRequestHandler,
  createIntentSocketServer,
};
