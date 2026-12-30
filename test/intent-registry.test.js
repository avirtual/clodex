'use strict';

// Differential + contract tests for intent-registry.js (plugin plan §2.3).
//
// The load-bearing one is `parseIntent === parseIntentLegacy`: the registry walk
// is a MOVE of the regex chain, so the only acceptable evidence is that the two
// agree on every input, field by field, over a corpus large enough to catch a
// reordering. `parseIntentLegacy` below is the chain as it stood on master
// before the extraction (comments stripped, otherwise byte-identical) — a frozen
// oracle, deliberately NOT imported from anywhere, so it cannot drift with the
// code it is checking.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { parseIntent, cleanLine } = require('../intent-scanner');
const registry = require('../intent-registry');
const { GATEABLE_INTENTS, PRIVILEGED_INTENTS, intentsAllowlistFromChecked } = require('../intent-catalog');

// --- the frozen legacy oracle -----------------------------------------------

function parseIntentLegacy(rawLine) {
  const cleaned = cleanLine(rawLine).trim();
  if (!cleaned) return null;

  const escMatch = cleaned.match(/^\\(\[agent:.*)/);
  if (escMatch) return { type: 'escape', text: escMatch[1] };

  const dmMatch = cleaned.match(/^\[agent:dm\s+(\S+?)((?:\s+(?:urgent|ref:[^\s\]]*))*)\]\s*(.*)/s);
  if (dmMatch) {
    const toks = dmMatch[2].split(/\s+/).filter(Boolean);
    const refs = toks.filter((t) => t !== 'urgent').map((t) => t.slice(4));
    const urgents = toks.length - refs.length;
    if (urgents > 1 || refs.length > 1 || (refs.length && !/^[A-Za-z0-9._-]{1,48}$/.test(refs[0]))) return null;
    if (!refs.length) return { type: 'dm', target: dmMatch[1], urgent: urgents === 1, body: dmMatch[3] };
    return { type: 'dm', target: dmMatch[1], urgent: urgents === 1, ref: refs[0], body: dmMatch[3] };
  }

  const subMatch = cleaned.match(/^\[agent:sub\s+(\S+)\]\s*(.*)/s);
  if (subMatch) return { type: 'sub', target: subMatch[1], body: subMatch[2] };

  const resendMatch = cleaned.match(/^\[agent:resend\s+([a-z0-9]+)\]\s*$/i);
  if (resendMatch) return { type: 'resend', id: resendMatch[1].toLowerCase() };

  if (/^\[agent:who\]\s*$/.test(cleaned)) return { type: 'who' };
  const dms = cleaned.match(/^\[agent:dms(?:\s+([^\]]*?))?\s*\]\s*(.*)$/);
  if (dms) {
    const toks = (dms[1] || '').split(/\s+/).filter(Boolean);
    const sub = toks.length ? toks.shift().toLowerCase() : null;
    const out = { type: 'dms', sub, target: null, id: null, words: '', sinceMs: null, limit: null, beforeId: null, bad: null };
    const unit = { m: 60000, h: 3600000, d: 86400000, w: 604800000 };
    const rest = [];
    for (const t of toks) {
      let o;
      if ((o = t.match(/^since:(\d{1,5})([mhdw])$/i))) out.sinceMs = Number(o[1]) * unit[o[2].toLowerCase()];
      else if ((o = t.match(/^limit:(\d{1,3})$/i))) out.limit = Number(o[1]);
      else if ((o = t.match(/^before:(\S+)$/i))) out.beforeId = o[1];
      else if (/^(since|limit|before):/i.test(t)) out.bad = out.bad || t;
      else rest.push(t);
    }
    if (sub === 'with') out.target = rest.shift() || null;
    if (sub === 'id') out.id = rest.shift() || null;
    out.words = [...rest, dms[2].trim()].filter(Boolean).join(' ');
    return out;
  }

  if (/^\[agent:name\]\s*$/.test(cleaned)) return { type: 'name' };

  if (/^\[agent:end\]\s*$/.test(cleaned)) return { type: 'end' };

  const ctxMatch = cleaned.match(/^\[agent:context\s+(\S+)\]\s*(.*)/s);
  if (ctxMatch) return { type: 'context', sub: ctxMatch[1].toLowerCase(), body: ctxMatch[2] };

  const scratchMatch = cleaned.match(/^\[agent:scratch\s+(begin|end|cancel|mark|rewind)((?:\s+[^\]\s]+)*)\s*\]\s*(.*)$/s);
  if (scratchMatch) {
    return { type: 'scratch', sub: `${scratchMatch[1]}${scratchMatch[2]}`.trim().toLowerCase().replace(/\s+/g, ' '), body: scratchMatch[3] };
  }

  const probeMatch = cleaned.match(/^\[agent:probe(?:\s+([^\]]*?))?\s*\]\s*(.*)$/s);
  if (probeMatch) return { type: 'probe', sub: (probeMatch[1] || '').trim().toLowerCase() || 'begin', body: probeMatch[2] };

  const memMatch = cleaned.match(/^\[agent:memory\s+(\S+)\]\s*(.*)/s);
  if (memMatch) return { type: 'memory', sub: memMatch[1].toLowerCase(), body: memMatch[2] };

  const profileMatch = cleaned.match(/^\[agent:profile(?:\s+([^\]\s]+))?(?:\s+([^\]\s]+))?\s*\]\s*(.*)$/s);
  if (profileMatch) return { type: 'profile', sub: (profileMatch[1] || '').toLowerCase(), key: profileMatch[2] || '', body: profileMatch[3] };

  const fileMatch = cleaned.match(/^\[agent:file\s+(\S+)\s+(.+?)\]\s*$/);
  if (fileMatch) return { type: 'file', sub: fileMatch[1].toLowerCase(), path: fileMatch[2].trim() };

  // Worth stating so nobody reads the differential as evidence the shipped regex
  // is CORRECT: this block is a byte copy of parseTerm, so the two can only
  // disagree about chain ORDER, never about the pattern. And the order claim is
  // weak here too — `^\[agent:term` and `^\[agent:exec` are disjoint anchored
  // prefixes, so the "order-sensitive pair" in the corpus below cannot actually
  // be broken by moving either row. The real coverage for term parsing is the
  // corpus itself and the raw-body tests further down.
  const termMatch = cleaned.match(/^\[agent:term\s+(\S+)\]\s*(.*)/s);
  if (termMatch) return { type: 'term', sub: termMatch[1].toLowerCase(), body: termMatch[2] };

  const execMatch = cleaned.match(/^\[agent:exec\s+(\S+)\]\s*(.*)/s);
  if (execMatch) return { type: 'exec', cmd: execMatch[1], body: execMatch[2] };

  const remindMatch = cleaned.match(/^\[agent:remind\s+([^\]]+)\]\s*(.*)/s);
  if (remindMatch) return { type: 'remind', spec: remindMatch[1].trim(), body: remindMatch[2] };

  const shoutMatch = cleaned.match(/^\[agent:shout\]\s*(.*)/s);
  if (shoutMatch) return { type: 'shout', body: shoutMatch[1] };
  const shoutAsk = cleaned.match(/^\[agent:shout ask\]\s*(.*)/s);
  if (shoutAsk) return { type: 'shout', sub: 'ask', body: shoutAsk[1] };
  if (/^\[agent:shout list\]/.test(cleaned)) return { type: 'shout', sub: 'list', body: '' };
  const shoutResolve = cleaned.match(/^\[agent:shout resolve ([A-Za-z0-9]{1,16}) ([a-z]{1,16})\]\s*([^\n]*)/);
  if (shoutResolve) return { type: 'shout', sub: 'resolve', id: shoutResolve[1], state: shoutResolve[2], body: shoutResolve[3] };

  const teamReviewMatch = cleaned.match(/^\[agent:team-review\]\s*(.*)/s);
  if (teamReviewMatch) return { type: 'team-review', body: teamReviewMatch[1] };

  const reviewDoneMatch = cleaned.match(/^\[agent:review-done\]\s*(.*)/s);
  if (reviewDoneMatch) return { type: 'review-done', body: reviewDoneMatch[1] };

  const rebootMatch = cleaned.match(/^\[agent:reboot\]\s*(.*)/s);
  if (rebootMatch) return { type: 'reboot', body: rebootMatch[1] };

  const permitMatch = cleaned.match(/^\[agent:permit\s+([^\s\]]+)\s+([^\s\]]+)\s+(allow|deny)\]\s*$/);
  if (permitMatch) return { type: 'permit', seat: permitMatch[1], id: permitMatch[2], choice: permitMatch[3] };

  const ctlMatch = cleaned.match(/^\[agent:ctl\s+([A-Za-z0-9._-]{1,32})\]\s*([^\n]*)/);
  if (ctlMatch) return { type: 'ctl', ctx: ctlMatch[1], line: ctlMatch[2].trim() };

  const taskMatch = cleaned.match(/^\[agent:task\s+(add|assign|start|done|reject|respec|cancel|accept|park|verify|unhold|retry|list)\b([^\]]*)\]\s*(.*)/s);
  if (taskMatch) {
    const sub = taskMatch[1];
    const argToks = taskMatch[2].trim().split(/\s+/).filter(Boolean);
    const body = taskMatch[3];
    // t174/t897: `park` and `start` are modifiers on add, filtered out of the
    // positionals so neither is read as the assignee. Lockstep rule as in t80.
    if (sub === 'add') {
      const park = argToks.includes('park');
      const start = argToks.includes('start');
      const dup = argToks.includes('dup');
      const staging = argToks.includes('staging');
      // t673: `reviewer:<template>` joins them as a keyed modifier, filtered
      // out of the positionals. Updated here in lockstep with parseTask, per the
      // rule below — a shape change that lands in only one copy stops the
      // differential covering the verb at all.
      const rvTok = /^reviewer:(.+)$/;
      const dnTok = /^done:/i;
      const dn = argToks.filter((t) => dnTok.test(t)).map((t) => t.slice(5));
      const done = dn.length ? { done: dn[0], ...(dn.length > 1 ? { doneRepeated: true } : {}) } : {};
      const reviewer = (argToks.find((t) => rvTok.test(t)) || '').replace(/^reviewer:/, '') || null;
      const rest = argToks.filter((t) => t !== 'park' && t !== 'start' && t !== 'dup' && t !== 'staging' && !dnTok.test(t) && !rvTok.test(t));
      return { type: 'task', sub, who: rest[0] || null, id: null, park, start, dup, ...(staging ? { staging: true } : {}), ...done, reviewer, body };
    }
    if (sub === 'assign') return { type: 'task', sub, id: argToks[0] || null, who: argToks[1] || null, body: '' };
    // t80: list carries an optional state filter from the bracket. Updated here
    // in lockstep with parseTask — this copy exists to catch UNINTENDED drift
    // between the walk and the legacy chain, so a deliberate, reviewed shape
    // change belongs in both or the pin stops meaning anything.
    if (sub === 'list') return { type: 'task', sub, id: null, who: null, filter: argToks[0] || null, body: '' };
    // t308 added `start` to parseTask and did NOT update this copy. The gap
    // stayed invisible because the corpus is harvested from QUOTED string
    // literals and the only `task start` in a harvested file sat inside a
    // regex literal — so no corpus line ever reached the divergence. Fuzzing
    // the oracle against the walk (2000 generated lines) found this and only
    // this. Keep the lockstep rule above in force: a new sub-verb lands here
    // in the same commit, or the differential silently stops covering it.
    if (sub === 'start') {
      const rvTok = /^reviewer:(.+)$/;
      const reviewer = (argToks.find((t) => rvTok.test(t)) || '').replace(/^reviewer:/, '') || null;
      const rest = argToks.filter((t) => !rvTok.test(t));
      return { type: 'task', sub, id: rest[0] || null, who: null, reviewer, body: '' };
    }
    if (sub === 'park' || sub === 'verify' || sub === 'retry') return { type: 'task', sub, id: argToks[0] || null, who: null, body: '' };
    if (sub === 'done') {
      const tm = /^([^@]+)@((?!\.+$)[a-zA-Z0-9._-]{1,64})$/.exec(argToks[0] || '');
      return tm
        ? { type: 'task', sub, id: tm[1], who: null, board: tm[2], body }
        : { type: 'task', sub, id: argToks[0] || null, who: null, board: null, body };
    }
    return { type: 'task', sub, id: argToks[0] || null, who: null, body };
  }

  // t751: `create` is its own TYPE, and its row sits ahead of the team row — so
  // this copy must sit ahead of the team match too, or the two chains disagree
  // about which arm claims `[agent:team create …]`. The same lockstep rule the
  // task and team copies above state.
  const teamCreateMatch = cleaned.match(/^\[agent:team\s+create\b([^\]]*)\]\s*(.*)/s);
  if (teamCreateMatch) {
    const argStr = teamCreateMatch[1];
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
      body: teamCreateMatch[2],
    };
  }

  const teamMatch = cleaned.match(/^\[agent:team\s+(role-add|role-set|role-rm|role-rename|watchdog|gather|set-lead|bind|unbind|roster|template-save|template-rm|prompt-save|prompt-rm|sandbox|box|trunk|staging|test-roots|union-paths|regen-paths|done|merge-lane|merge-batch|worktrees|hands|runner|exec-grant|exec-revoke|exec-list|fresh)\b([^\]]*)\]\s*(.*)/s);
  if (teamMatch) {
    const sub = teamMatch[1];
    const argStr = teamMatch[2];
    const body = teamMatch[3];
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
    if (sub === 'runner') return registry.parseTeamRunner(argStr, positional, body);
    if (sub === 'role-rename') return { type: 'team', sub, name: positional[0] || null, to: positional[1] || null, body: '' };
    if (sub === 'exec-grant' || sub === 'exec-revoke') return { type: 'team', sub, name: positional[0] || null, id: positional[1] || null, body: '' };
    if (sub === 'exec-list') return { type: 'team', sub, body: '' };
    if (sub === 'fresh') return { type: 'team', sub, name: positional[0] || null, body: '' };
    // t701's gather, landed here in the same commit as parseTeam's — the same
    // lockstep rule the task copy above states, and the reason it is stated:
    // a sub-verb in only one copy is a sub-verb the differential stops covering.
    if (sub === 'gather') return { type: 'team', sub, dry: positional[0] === 'dry', body: '' };
    // t753's four file verbs, mirrored here in the same commit as parseTeam's —
    // same lockstep rule as gather above.
    if (sub === 'template-save') return { type: 'team', sub, stem: positional[0] || null, body };
    if (sub === 'template-rm') return { type: 'team', sub, stem: positional[0] || null, body: '' };
    if (sub === 'prompt-save') return { type: 'team', sub, kind: positional[0] || null, stem: positional[1] || null, body };
    if (sub === 'prompt-rm') return { type: 'team', sub, kind: positional[0] || null, stem: positional[1] || null, body: '' };
    if (sub === 'box') {
      const fileM = positional[0] === 'set' ? argStr.match(/\bfile:(\S+)/) : null;
      return { type: 'team', sub, action: positional[0] || 'show', ...(fileM ? { file: fileM[1] } : {}), body: (positional[0] || 'show') === 'set' ? body : '' };
    }
    // t808's sandbox verb, mirrored here in the same commit as parseTeam's —
    // same lockstep rule as gather and the four file verbs above.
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

  const spawnMatch = cleaned.match(/^\[agent:spawn\s+(.+)\]\s*$/);
  if (spawnMatch) {
    const argstr = spawnMatch[1];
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

  return null;
}

// --- the corpus --------------------------------------------------------------

// Scan for string literals in CODE positions only. A quote-pairing regex over
// raw bytes cannot do this: a quote in prose opens a literal that closes at the
// next quote anywhere downstream, so every literal after it pairs on shifted
// boundaries. A BACKTICK in a comment is the vector with reach: in THIS scanner
// single quotes abort at the newline, so `caller's job` cannot desync past its
// own line; under the old byte pairer it could, which is what dropped
// `[agent:context clear]`.
//
// The mis-pairing was silent in BOTH directions, and over-collection was the
// larger half. (t348 measured 106 real literals dropped and 1100 comment/code
// fragments swept in, against a one-off oracle — a historical finding, not
// something this file can check. What the tree checks is the consequence: the
// `[agent:context clear]` anchor and the `});` sentinel below.)
//
// Comments cannot be stripped in a separate pass first: a `//` inside a string
// literal is not a comment, so recognizing the two requires one shared pass.
// The `http://` line in the scanner's unit test is what pins that.
// Regex literals are skipped because a quote inside one is not a quote — the
// balanced backticks in `/^\[agent:\?\] ... `\[agent:frobnicate now\]`/` would
// otherwise be read as a template literal and donate its body to the corpus;
// an ODD backtick in a regex would desync to the next backtick anywhere
// downstream.
//
// KNOWN LIMIT: `${}` depth is counted so a nested template literal cannot end
// the outer one, but the count is brace-naive — a `}` inside a string inside an
// interpolation (`${ x === '}' ? a : b }`) miscounts. No such site exists in the
// harvested files today. It degrades to over-collecting one literal, not to
// cross-file desync, because a template body carrying `${` is dropped downstream.
function stringLiteralsInCode(src) {
  const out = [];
  // A `/` starts a regex only where an expression may begin. After an
  // identifier, number, `)` or `]` it is division, so those are excluded.
  const REGEX_MAY_FOLLOW = /[=(,:[!&|?{};+\-*%~^]/;
  let prevSig = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2);
      if (i < 0) break;
      i += 2;
      continue;
    }
    if (c === '/' && (prevSig === '' || REGEX_MAY_FOLLOW.test(prevSig))) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length) {
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '\n') { j = -1; break; }
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) break;
        j++;
      }
      if (j > 0) { i = j + 1; prevSig = '/'; continue; }
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      let body = '';
      let depth = 0;
      while (j < src.length) {
        const d = src[j];
        if (d === '\\') { body += src.slice(j, j + 2); j += 2; continue; }
        if (c === '`' && d === '$' && src[j + 1] === '{') { depth++; body += '${'; j += 2; continue; }
        if (depth > 0 && d === '}') { depth--; body += d; j++; continue; }
        if (d === c && depth === 0) break;
        // An unterminated single/double quote is an apostrophe we mis-read;
        // abandon it rather than swallowing the rest of the file.
        if (d === '\n' && c !== '`') { j = -1; break; }
        body += d;
        j++;
      }
      // `src[j] === c` and not merely `j > 0`: the loop also exits by running
      // off the end, and a backtick has no newline guard to stop it, so one
      // unpartnered backtick would otherwise push the whole file tail as a
      // literal — mass over-collection, the failure this scanner exists to end.
      if (j > 0 && src[j] === c) { out.push(body); i = j + 1; prevSig = c; continue; }
    }
    if (!/\s/.test(c)) prevSig = c;
    i++;
  }
  return out;
}

// Harvested LIVE from the three files named below rather than copied: every
// non-interpolated string literal in them that mentions `[agent:` is a line
// someone once thought worth asserting on. It does NOT grow with the suite —
// a new intent test file contributes nothing until it is added here, which is
// how a sub-verb went uncovered for an entire release cycle. The sub-verb
// guards below, not this harvest, are what make coverage a mechanism.
function harvestedLines() {
  const out = new Set();
  for (const f of ['intent-scanner.test.js', 'session-manager.test.js', 'ipc-prompt.test.js']) {
    let src;
    try { src = fs.readFileSync(path.join(__dirname, f), 'utf8'); } catch { continue; }
    // Escapes are decoded through JSON where possible so a literal `\[agent:`
    // in the source becomes a real backslash in the corpus.
    for (const raw of stringLiteralsInCode(src)) {
      if (!raw.includes('[agent:')) continue;
      if (raw.includes('${')) continue;
      let decoded = raw;
      try { decoded = JSON.parse(`"${raw.replace(/"/g, '\\"')}"`); } catch { /* keep raw */ }
      for (const line of decoded.split('\n')) out.add(line);
    }
  }
  return [...out];
}

// Adversarial cases the harvest can't be trusted to contain: every verb in
// every shape, the order-sensitive pairs, and the near-misses.
const ADVERSARIAL = [
  '', '   ', 'plain prose', 'talking about [agent:who] mid-line',
  '\\[agent:who]', '\\[agent:dm bob] hi', '\\\\[agent:who]',
  '[agent:who]', '[agent:who] ', '[agent:who] extra', '[agent:WHO]',
  '[agent:dms find hi]', '[agent:dms with bob@lap since:2h] x', '[agent:dms]', '[agent:dmsx]',
  '[agent:name]', '[agent:name] extra',
  '[agent:end]', '[agent:end] ', '[agent:end] trailing',
  '[agent:dm bob]', '[agent:dm bob] hello', '[agent:dm bob urgent] hello',
  '[agent:dm bob  urgent]', '[agent:dm bob@peer urgent] x', '[agent:dm]',
  '[agent:dm a b c] body', '[agent:dm bob] line1\nline2',
  '[agent:dm x@p ref:abc urgent] hi', '[agent:dm x@p urgent ref:abc] hi', '[agent:dm x@p ref:a/b] hi',
  '[agent:dm x@p ref:] hi', '[agent:dm x@p ref:a ref:b] hi', '[agent:dm bob ref:t1] local',
  '[agent:sub subq-live] hi', '[agent:sub a606bb8c5bfa9764e] line one\nline two',
  '[agent:sub ../x] y', '[agent:sub]', '[agent:sub  x]',
  '[agent:resend abc123]', '[agent:resend ABC123]', '[agent:resend abc-123]',
  '[agent:resend abc123] trailing', '[agent:resend]',
  '[agent:context compact]', '[agent:context compact] pickup note',
  '[agent:context CLEAR]', '[agent:context reload]', '[agent:context]',
  '[agent:context two words]',
  '[agent:scratch begin]', '[agent:scratch begin] trailing',
  '[agent:scratch end] a summary', '[agent:scratch end]',
  '[agent:scratch end] line one\nline two', '[agent:scratch END] shouty',
  '[agent:scratch cancel]', '[agent:scratch cancel] trailing',
  '[agent:scratch]', '[agent:scratch resume]', '[agent:scratch  begin]',
  '[agent:scratch mark a]', '[agent:scratch mark]', '[agent:scratch rewind]',
  '[agent:scratch rewind a]', '[agent:scratch rewind a replay]', '[agent:scratch rewind replay]',
  '[agent:scratch mark replay]', '[agent:scratch begin a]', '[agent:scratch end a]',
  '[agent:scratch cancel a]', '[agent:scratch rewind a] a note\nline two',
  '[agent:scratch cancel replay]', '[agent:scratch mark a-b.c_1]', '[agent:scratch mark a b]',
  '[agent:scratch mark aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa]', '[agent:scratch rewind] noteless',
  '[agent:probe] q', '[agent:probe]', '[agent:probe] line one\nline two', '[agent:probe end] s',
  '[agent:probe end]', '[agent:probe cancel]', '[agent:probe cancel] trailing', '[agent:probe mark x]',
  '[agent:probe  END ]',
  '[agent:memory list]', '[agent:memory remember] text', '[agent:memory RECALL] q',
  '[agent:memory]',
  '[agent:profile set mood] calm', '[agent:profile drop mood]', '[agent:profile SET plan]\n- e4',
  '[agent:profile frob mood]', '[agent:profile set Bad] x', '[agent:profile]', '[agent:profile set a b] x',
  '[agent:file view /a/b.txt]', '[agent:file open /a b/c.txt]',
  '[agent:file VIEW x]', '[agent:file view]', '[agent:file view x] trailing',
  '[agent:exec cmd]', '[agent:exec cmd] {"a":1}', '[agent:exec]',
  '[agent:exec a b] x',
  // term is body-based because a shell command contains `]`, quotes and
  // arbitrary bytes. The bracket-content cases below are the ones that would
  // break a bracket-based parse, and the `term exec` / `exec` pair is the
  // order-sensitive one: `[agent:term exec ...]` must never be read as an exec.
  '[agent:term exec] ls -la', '[agent:term exec] git log --oneline | head -3',
  '[agent:term exec] echo "a]b" && echo \'c;d\'', '[agent:term exec]',
  '[agent:term EXEC] ls', '[agent:term]', '[agent:term exec ls]',
  '[agent:term status]', '[agent:term exec] multi\nline body',
  '[agent:remind every 30m] text', '[agent:remind in 45m]',
  '[agent:remind on compact] re-read', '[agent:remind cron 0 9 * * *] x',
  '[agent:remind list]', '[agent:remind]', '[agent:remind cancel abc]',
  '[agent:shout]', '[agent:shout] note', '[agent:shout extra]',
  '[agent:shout ask] decide\nline two', '[agent:shout ask]', '[agent:shout list]', '[agent:shout list] trailing',
  '[agent:shout resolve ab12cd withdrawn] moot now', '[agent:shout resolve ab12cd answered] x',
  '[agent:shout resolve ab12cd]', '[agent:shout resolve]',
  '[agent:team-review]', '[agent:team-review] scope text',
  '[agent:review-done]', '[agent:review-done] verdict',
  '[agent:reboot]', '[agent:reboot] reason text', '[agent:reboot extra]',
  '[agent:permit hand-9 req-1 allow]', '[agent:permit hand-9 req-1 deny]', '[agent:permit hand-9 req-1 always]',
  '[agent:ctl ios] get sessions -o json', '[agent:ctl] get', '[agent:ctl a/b] get', '[agent:ctl ios]',
  '[agent:task add]', '[agent:task add reviewer] spec', '[agent:task add] spec',
  '[agent:task assign t1 bob]', '[agent:task assign t1]', '[agent:task assign]',
  '[agent:task done t1] report', '[agent:task reject t1] why',
  '[agent:task cancel t1]', '[agent:task cancel t1] why', '[agent:task list]',
  '[agent:task accept t1]', '[agent:task accept t1] note', '[agent:task accept]',
  '[agent:task list] trailing', '[agent:task foo]', '[agent:task]',
  '[agent:task added t1]',
  '[agent:task park t1]', '[agent:task verify t1]', '[agent:task retry t1]', '[agent:task unhold t1] why', '[agent:task park t1] why', '[agent:task park]',
  '[agent:task start]', '[agent:task start t1]', '[agent:task start t1] trailing',
  '[agent:task started t1]',
  '[agent:task add park] spec', '[agent:task add park hand] spec',
  '[agent:task add hand park] spec', '[agent:task add parked] spec',
  '[agent:task add start] spec', '[agent:task add start hand] spec',
  '[agent:task add hand start] spec', '[agent:task add started] spec',
  '[agent:task add hand park start] spec',
  '[agent:team role-add lead] brief', '[agent:team role-add lead prompt:p.md] brief',
  '[agent:team role-set lead template:t] brief', '[agent:team role-rm lead]',
  '[agent:team role-add hand dispatch:worktree template:t] brief', '[agent:team role-set hand cwd:/tmp/x] ',
  '[agent:team role-rename a b]', '[agent:team watchdog 5000]',
  '[agent:team gather]', '[agent:team gather dry]', '[agent:team gather junk]',
  '[agent:team gatherx]',
  '[agent:team set-lead bob]', '[agent:team set-lead]', '[agent:team set-lead a b]',
  '[agent:team bind bob hand]', '[agent:team bind bob]', '[agent:team bind]', '[agent:team bindx bob]',
  '[agent:team unbind bob]', '[agent:team unbind]', '[agent:team roster]', '[agent:team roster extra]',
  '[agent:team trunk main]', '[agent:team trunk]',
  '[agent:team staging stage-1]', '[agent:team staging off]', '[agent:team staging]', '[agent:team stagingx]',
  '[agent:task add hand staging] spec', '[agent:task add staging start hand] spec',
  '[agent:team test-roots test app/web/test]', '[agent:team test-roots off]', '[agent:team test-roots]', '[agent:team test-rootsx]',
  '[agent:team union-paths data/list.json docs/log.md]', '[agent:team union-paths off]', '[agent:team union-paths]', '[agent:team union-pathsx]',
  '[agent:team regen-paths web-dist/index.html=build:web gen:scripts/build-web.js check:test/web-dist-fresh.test.js]', '[agent:team regen-paths off]', '[agent:team regen-paths]', '[agent:team regen-pathsx]',
  '[agent:team done report]', '[agent:team done]', '[agent:team donex]',
  '[agent:team merge-lane candidate]', '[agent:team merge-lane]', '[agent:team merge-lanex]',
  '[agent:team merge-batch 2]', '[agent:team merge-batch off]', '[agent:team merge-batch]', '[agent:team merge-batchx]',
  '[agent:team worktrees in-root]', '[agent:team worktrees]', '[agent:team worktreesx]',
  '[agent:team hands 3]', '[agent:team hands off]', '[agent:team hands]', '[agent:team handsx]',
  '[agent:team runner runner-1]', '[agent:team runner off]', '[agent:team runner drop]', '[agent:team runner laptop restore]', '[agent:team runner hands:full]', '[agent:team runner gate:on]', '[agent:team runner gate:on fallback:hold]', '[agent:team runner run:30]', '[agent:team runner run:off]', '[agent:team runner hand-env:A=1 hand-env:B= hand-env:off]', '[agent:team runner]', '[agent:team runnerx]',
  '[agent:team exec-grant hand-1 my-cmd]', '[agent:team exec-revoke hand-1 my-cmd]', '[agent:team fresh hand-1]', '[agent:team fresh]', '[agent:team fresh a@b]', '[agent:team freshx a]', '[agent:team exec-list]', '[agent:team exec-grant]', '[agent:team exec-grant bob@peer my-cmd]', '[agent:team exec-grantx a b]',
  '[agent:team template-save hand-seat] {"type":"claude"}', '[agent:team template-save]',
  '[agent:team template-rm hand-seat]', '[agent:team template-rmx hand-seat]',
  '[agent:team prompt-save system lead] body text', '[agent:team prompt-save append lead] body',
  '[agent:team prompt-save lead] body', '[agent:team prompt-save]',
  '[agent:team prompt-rm system lead]', '[agent:team prompt-rm append lead]',
  '[agent:team sandbox]', '[agent:team sandbox rebuild ref:t9-x]', '[agent:team sandbox down]',
  '[agent:team sandbox status]', '[agent:team sandbox ref:release/1.2]', '[agent:team sandboxx]',
  '[agent:team sandbox port add 3000:3100 proto:http dev server]', '[agent:team sandbox port rm 3000]', '[agent:team sandbox port list]',
  '[agent:team sandbox bootstrap packages smbclient mariadb-server]', '[agent:team sandbox bootstrap setup] echo hi',
  '[agent:team sandbox bootstrap show setup]', '[agent:team sandbox bootstrap clear]', '[agent:team sandbox restart]', '[agent:team box]', '[agent:team box set] FROM node:25', '[agent:team box set file:ops/Dockerfile.box]', '[agent:team box init]', '[agent:team box show]', '[agent:team box clear]',
  '[agent:team create shop root:/proj/shop]',
  '[agent:team create shop root:/proj/shop share-root:yes]', '[agent:team create share-root:no shop root:/proj/shop]',
  '[agent:team create shop root:/proj/shop done:report]',
  '[agent:team create shop root:/proj/shop lead:boss]',
  '[agent:team create lead:boss root:/proj/shop shop]',
  '[agent:team create shop]', '[agent:team create root:/proj/shop]',
  '[agent:team create shop root:rel/path]', '[agent:team create]',
  '[agent:team create shop root:/proj/shop] trailing',
  '[agent:team create shop root:/proj/shop] first line of the brief',
  '[agent:team create shop root:/proj/shop lead:boss] first line of the brief',
  '[agent:team create shop root:/proj/shop mode:interview] brief',
  '[agent:team create shop root:/proj/shop mode:kickstart] brief',
  '[agent:team create shop root:/proj/shop mode:bogus] brief',
  '[agent:team create mode:interview root:/proj/shop shop]',
  '[agent:team create shop root:/proj/shop kit:default]',
  '[agent:team create shop root:/proj/shop kit:clodex] brief',
  '[agent:team create kit:? root:/proj/shop shop]',
  '[agent:team create shop root:/proj/shop kit:]',
  '[agent:team create shop root:/proj/shop kit:a kit:b]',
  '[agent:team created shop root:/p]',
  '[agent:team watchdog abc]', '[agent:team watchdog]', '[agent:team foo]',
  '[agent:team]', '[agent:team-reviewer]',
  '[agent:spawn name:x cwd:/a]', '[agent:spawn name:x cwd:/a template:t]',
  '[agent:spawn name:x cwd:/a worktree:b]', '[agent:spawn worktree:feature/b name:x cwd:/a]',
  '[agent:spawn name:x cwd:/a worktree:]',
  '[agent:spawn]', '[agent:spawn junk]', '[agent:spawn name:x cwd:/a] trailing',
  '[agent:unknownverb]', '[agent:]', '[agent:', '[agent:dm',
  '• [agent:who]', '  [agent:who]', '─ [agent:dm bob] hi',
  '\x1b[32m[agent:who]\x1b[0m',
];

const CORPUS = [...new Set([...ADVERSARIAL, ...harvestedLines()])];

// ── t313: the "every verb in every shape" claim, enforced ───────────────────
//
// ADVERSARIAL's comment claims it covers every verb in every shape. Nothing
// checked that, and it was false: t308 added `start` to parseTask, the frozen
// oracle above was never updated in lockstep, and NO corpus line reached the
// divergence — so the differential stayed green over a sub-verb it did not
// parse at all, from t308 until a `task start` literal happened to land in a
// harvested file. A universal asserted in prose is the defect class; this
// converts it into a mechanism.
//
// The corpus does NOT grow with the suite: harvestedLines reads three
// hardcoded files, so the `task start` literals that have been in
// test/task-start.test.js since t308 were never harvested. Widening the
// harvest is the other possible fix and is deliberately NOT taken here — it
// would pull in every future intent-mentioning test file and make this
// differential fail for reasons unrelated to the walk. Naming the verbs is the
// narrower guarantee.
//
// The verb lists are DERIVED from intent-registry.js's own source rather than
// retyped, so a new sub-verb cannot be added to the grammar without either
// appearing in the corpus or turning this red. Reading source text is uglier
// than importing a constant, but the alternations are regex literals inside
// functions — exporting them purely for this test would reshape production to
// suit the suite. The empty-derivation trap is guarded below: if a regex ever
// stops matching, an empty list makes `every` vacuously true, which is
// precisely how a guard like this rots into a no-op.
//
// t338: parameterised over the FAMILY, because `task` was not the only verb
// with a closed sub-verb alternation — `team` has the identical shape and was
// unguarded.
//
// t343: matched on the PRESENCE of a `|` inside the group rather than on an
// alphabet of members. A `[a-z|-]` class silently fails to read a family whose
// verbs contain a digit or an underscore, or whose group nests — and a failed
// read here returns [], which the caller's floor is the only thing standing
// between and a vacuous pass. This must stay in lockstep with the closure
// scan below: a family that scan can DETECT but this cannot ENUMERATE is a
// guard that names the hole and then measures nothing inside it.
function subVerbsFromSource(family) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'intent-registry.js'), 'utf8');
  const m = src.match(new RegExp(`agent:${family}\\\\s\\+\\(([^)]*\\|[^)]*)\\)`));
  return m ? m[1].split('|') : [];
}

// The families whose parse function pins a CLOSED list of sub-verbs in its
// bracket regex. Verbs like context/memory/file/term capture `(\S+)` instead:
// they have no list to drift out of sync with, so there is nothing for a
// coverage guard to enumerate.
const CLOSED_SUB_VERB_FAMILIES = ['task', 'team', 'scratch'];

// Per-family anti-vacuity floor. Each is the count the family HAD when it was
// pinned, so shrinking the grammar trips this rather than quietly shrinking
// what the loop below iterates. A single shared floor would have to be the
// smallest family's and would stop measuring every larger one.
const MIN_SUBS = { task: 9, team: 11, scratch: 5 };

function corpusCovers(family, sub) {
  return CORPUS.some((line) => {
    const i = parseIntent(line);
    return i && i.type === family && i.sub === sub;
  });
}

test('t313/t338: every sub-verb of a closed-alternation family appears in the corpus', () => {
  for (const family of CLOSED_SUB_VERB_FAMILIES) {
    const verbs = subVerbsFromSource(family);
    // Without this the assertion below iterates nothing and passes no matter
    // what the corpus contains — the exact shape of vacuity this guard stops.
    assert.ok(verbs.length >= MIN_SUBS[family], `ENTER: read the ${family} alternation from intent-registry.js (got ${JSON.stringify(verbs)})`);
    for (const v of verbs) {
      assert.ok(corpusCovers(family, v),
        `no corpus line parses to ${family}/${v} — the differential does not cover it`);
    }
  }
  // `start` was added to parseTask in t308 and went uncovered until t333 — its
  // absence from the derived list IS that defect record, which is why this one
  // verb is named while the rest are left to the floor above. If the verb is
  // ever legitimately renamed, update this pin.
  assert.ok(subVerbsFromSource('task').includes('start'), 'ENTER: task/start is in the derived list');
});

// The guard above only covers families someone remembered to list. This one
// makes forgetting loud: a THIRD closed alternation landing in
// intent-registry.js turns it red rather than shipping unguarded, which is the
// exact way `team` stayed uncovered while `task` was fixed. It reads that ONE
// file — grammar supplied from anywhere else is outside its reach.
//
// t343: the scan keys on a `|` being present inside the group, not on the
// alphabet its members are drawn from. The earlier `[a-z|-]` class made the
// guard itself shape-dependent: a family spelled `(v1|v2)` or `(a_b|c)` did
// not match, `found` stayed equal to the guarded list, and the deepStrictEqual
// passed while the family shipped unguarded. `[^)]*` cannot cross the closing
// paren, and every other bracket regex in the file closes its first `)` with
// no `|` inside it, so requiring the alternation adds no false positives.
test('t338/t343: no closed sub-verb family exists that the coverage guard does not list', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'intent-registry.js'), 'utf8');
  const found = [...src.matchAll(/agent:([a-z-]+)\\s\+\(([^)]*\|[^)]*)\)/g)].map((m) => m[1]);
  assert.ok(found.length >= 2, `ENTER: the scan found the alternations (got ${JSON.stringify(found)})`);
  assert.deepStrictEqual([...new Set(found)].sort(), [...CLOSED_SUB_VERB_FAMILIES].sort());
});

test('corpus is big enough to be evidence', () => {
  assert.ok(CORPUS.length >= 150, `corpus is only ${CORPUS.length} lines`);
  // The harvest must actually be finding things; a silent regex breakage would
  // otherwise reduce this test to the hand-written list.
  assert.ok(harvestedLines().length >= 40, 'harvest found suspiciously few lines');
});

// t348: the harvest used to pair quotes over raw bytes, so an apostrophe in a
// prose comment desynced every literal below it. The floor above did NOT catch
// that — the broken pairer cleared it at 1276 lines, because the mis-pairing
// over-collected comment prose and code fragments far faster than it dropped
// real literals. Only an exact-set assertion separates the two, which is why
// this is deepStrictEqual and not a containment check: `includes` passes on the
// broken pairer.
test('t348: the literal scanner reads code positions only, exactly', () => {
  const fixture = [
    "const a = '[agent:who]';",
    // The apostrophe alone does not prove the comment arm: the single-quote
    // scan aborts at a newline, so it cannot desync past this line on its own.
    // A BACKTICK in comment prose is the live vector — it legally spans lines,
    // so an unskipped comment donates `[agent:ghost]` to the corpus as if a
    // test had asserted on it. (t348 measured 16 such fragments against a
    // one-off oracle — historical, not checkable here; this fixture is.)
    "// column-1 enforcement is the caller's job — see `[agent:ghost]` below",
    "const b = '[agent:context clear]';",
    'const c = "[agent:dm bob] hi";',
    // Same vector, block form: the backtick must not survive to the next line.
    "/* block comment, odd ' quote, open `[agent:phantom]",
    '   still inside the block comment */',
    "const d = /^\\[agent:\\?\\] `\\[agent:frobnicate now\\]`/;",
    "const e = '[agent:task done t1] report';",
    // Pins the comment block's claim that comments cannot be stripped in a
    // separate pre-pass: this `//` is inside a literal, so a pre-pass would
    // truncate the line and lose the intent. No harvested file has such a
    // literal today, which is exactly why the claim needs its own witness.
    "const u = 'see http://x [agent:who]';",
  ].join('\n');
  assert.deepStrictEqual(stringLiteralsInCode(fixture), [
    '[agent:who]',
    '[agent:context clear]',
    '[agent:dm bob] hi',
    '[agent:task done t1] report',
    'see http://x [agent:who]',
  ]);
});

test('t348: an unpartnered backtick cannot swallow the file tail', () => {
  // The quote arms abort at a newline, but a backtick legally spans lines, so
  // only the terminator check stops a stray one from returning everything after
  // it as a single literal.
  assert.deepStrictEqual(stringLiteralsInCode("const a = '[agent:who]';\nconst s = `unclosed\nmore [agent:dm bob] text\n"), ['[agent:who]']);
});

test('t348: a nested template literal does not end the outer one', () => {
  assert.deepStrictEqual(stringLiteralsInCode('const a = `outer ${ `${inner}` } tail`;'), ['outer ${ `${inner}` } tail']);
});

// The end-to-end anchor for the whole ticket. `[agent:context clear]` sits below
// the `caller's` apostrophe in intent-scanner.test.js and ADVERSARIAL carries
// only the uppercase `[agent:context CLEAR]`, so this line can ONLY arrive via a
// working harvest. It is also the exact literal a reviewer once claimed was
// harvested when it was not — the claim this test makes permanently checkable.
test('t348: the harvest reaches literals below a prose apostrophe', () => {
  const harvested = harvestedLines();
  assert.ok(harvested.includes('[agent:context clear]'),
    'harvest lost the literals below the apostrophe in intent-scanner.test.js');
  // The other half of the defect: byte-pairing swept in code fragments. A bare
  // `});` is not a string literal in any of the harvested files, so its presence
  // means the scanner is pairing quotes again rather than reading literals.
  assert.ok(!harvested.some((l) => l.trim() === '});'),
    'harvest is collecting code fragments, not string literals');
});

test('registry walk === legacy regex chain, field for field, over the whole corpus', () => {
  for (const line of CORPUS) {
    const got = parseIntent(line);
    const want = parseIntentLegacy(line);
    assert.deepStrictEqual(got, want, `parse differs for ${JSON.stringify(line)}`);
    if (got && want) {
      // deepStrictEqual would accept a differing key ORDER; the intents are
      // serialized into shadow keys and log lines, so pin the shape too.
      assert.deepStrictEqual(Object.keys(got), Object.keys(want), `key order differs for ${JSON.stringify(line)}`);
    }
  }
});

test('t1829 dm head carries an optional ref token; a bad ref token fails the whole head', () => {
  assert.deepStrictEqual(parseIntent('[agent:dm x@p ref:abc urgent] hi'),
    { type: 'dm', target: 'x@p', urgent: true, ref: 'abc', body: 'hi' });
  assert.deepStrictEqual(parseIntent('[agent:dm x@p urgent ref:abc] hi'),
    { type: 'dm', target: 'x@p', urgent: true, ref: 'abc', body: 'hi' });
  assert.deepStrictEqual(parseIntent('[agent:dm x@p] hi'),
    { type: 'dm', target: 'x@p', urgent: false, body: 'hi' });
  assert.strictEqual(parseIntent('[agent:dm x@p ref:a/b] hi'), null);
  assert.strictEqual(parseIntent(`[agent:dm x@p ref:${'a'.repeat(49)}] hi`), null);
  assert.strictEqual(parseIntent('[agent:dm x@p ref:a ref:b] hi'), null);
  assert.strictEqual(parseIntent('[agent:dm bob ref:t1] local').target, 'bob');
  assert.ok(registry.DM_REF_RE.test('t1830.x_y-z'));
});

test('every core verb in the catalog is reachable through the walk', () => {
  const seen = new Set();
  for (const line of CORPUS) {
    const i = parseIntent(line);
    if (i) seen.add(i.type);
  }
  for (const r of registry.CORE_ROWS) {
    assert.ok(seen.has(r.type), `corpus never produces a ${r.type} intent`);
  }
});

// --- row shape ---------------------------------------------------------------

test('core rows derive gateable/privileged/label from intent-catalog, never a copy', () => {
  for (const r of registry.CORE_ROWS) {
    const cat = GATEABLE_INTENTS.find((i) => i.type === r.type);
    assert.strictEqual(r.gateable, !!cat, `${r.type} gateable`);
    assert.strictEqual(r.label, cat ? cat.label : null, `${r.type} label`);
    assert.strictEqual(r.privileged, PRIVILEGED_INTENTS.has(r.type), `${r.type} privileged`);
    assert.strictEqual(r.source, 'core');
    assert.strictEqual(r.handler, null, 'core rows are dispatched by the switch, not a handler');
    // ipc-prompt's GRAMMAR_LINES owns prompt copy and its own ordering; a core
    // row carrying a line here would be a second copy of pinned prompt bytes.
    assert.strictEqual(r.promptLines, null, `${r.type} must not duplicate GRAMMAR_LINES`);
  }
});

test('name is parsed but not gateable; reboot is gateable and privileged', () => {
  assert.strictEqual(registry.rowFor('name').gateable, false);
  assert.strictEqual(registry.rowFor('reboot').gateable, true);
  assert.strictEqual(registry.rowFor('reboot').privileged, true);
});

// t751. `team-create` is a SEPARATE row from `team` precisely so it can carry a
// different gate: the whole point is a privileged verb, and a row that came back
// gateable-but-not-privileged would ride the all-enabled default onto every seat
// that has no explicit allowlist. Asserted against its neighbour, which must stay
// ordinary — one Set membership decides both, so pinning only the new row would
// pass on a change that made `team` privileged too and silently broke every
// existing lead.
test('t751: team-create is its own privileged row; plain team stays ordinary', () => {
  const create = registry.rowFor('team-create');
  assert.ok(create, 'team-create is a real registry verb');
  assert.strictEqual(create.gateable, true);
  assert.strictEqual(create.privileged, true);
  assert.strictEqual(registry.rowFor('team').privileged, false,
    'the lead-gated team verbs are NOT privileged — a seat with no allowlist still edits its own team');
  assert.strictEqual(registry.intentEnabledFor('team-create', null), false, 'absent list does not grant it');
  assert.strictEqual(registry.intentEnabledFor('team-create', []), false);
  assert.strictEqual(registry.intentEnabledFor('team-create', ['team-create']), true);
  assert.strictEqual(registry.intentEnabledFor('team', null), true,
    'and the ordinary team verbs still ride the living all-enabled default');
  // The strip at the mint/wire boundary follows from PRIVILEGED_INTENTS, so an
  // agent-authored template cannot grant itself the mint.
  assert.deepStrictEqual(registry.withoutPrivilegedIntentsFor(['dm', 'team-create', 'team']), ['dm', 'team']);
});

// t795. `mode:` reaches the handler as a field or the handler cannot refuse a bad
// one before the mkdir. The null case is the load-bearing half: kickstart is the
// default and is spelled by ABSENCE, so a parser that defaulted the field here
// would make an omitted mode indistinguishable from an explicit one.
test('t795: create carries mode:, and the positional name survives it', () => {
  const withMode = parseIntent('[agent:team create shop root:/x lead:shop-lead mode:interview] Ship it.');
  assert.strictEqual(withMode.mode, 'interview');
  assert.strictEqual(withMode.name, 'shop', 'mode:x is a kv, never the name');
  assert.strictEqual(withMode.root, '/x');
  assert.strictEqual(withMode.lead, 'shop-lead');
  assert.strictEqual(parseIntent('[agent:team create shop root:/x] Ship it.').mode, null,
    'omitted stays null — the handler, not the parser, decides what null means');
});

test('t808: sandbox parses action and ref as LITERALS — action defaults, ref does NOT', () => {
  // Literal objects, not field probes: the differential above proves the two
  // parser copies AGREE, and two copies of the same wrong default agree just as
  // well. `ref` stays NULL here on purpose — an absent kv must be distinguishable
  // from a typed one, or the handler cannot tell "leave the ref alone" from
  // "set it to master", which is what made `status` rewrite a tracked ref.
  assert.deepStrictEqual(parseIntent('[agent:team sandbox]'),
    { type: 'team', sub: 'sandbox', action: 'up', ref: null, body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team sandbox rebuild ref:t9-x]'),
    { type: 'team', sub: 'sandbox', action: 'rebuild', ref: 't9-x', body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team sandbox down]'),
    { type: 'team', sub: 'sandbox', action: 'down', ref: null, body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team sandbox status]'),
    { type: 'team', sub: 'sandbox', action: 'status', ref: null, body: '' });
  // ref: is a kv, so it can never be mistaken for the action positional.
  assert.deepStrictEqual(parseIntent('[agent:team sandbox ref:release/1.2]'),
    { type: 'team', sub: 'sandbox', action: 'up', ref: 'release/1.2', body: '' });
});

test('sandbox port parses op, container:host spec, proto and a multi-word label as LITERALS', () => {
  assert.deepStrictEqual(parseIntent('[agent:team sandbox port add 3000:3100 proto:http dev server]'),
    { type: 'team', sub: 'sandbox', action: 'port', ref: null, op: 'add', spec: '3000:3100', proto: 'http', label: 'dev server', body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team sandbox port rm 3000]'),
    { type: 'team', sub: 'sandbox', action: 'port', ref: null, op: 'rm', spec: '3000', proto: null, label: null, body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team sandbox port list]'),
    { type: 'team', sub: 'sandbox', action: 'port', ref: null, op: 'list', spec: null, proto: null, label: null, body: '' });
});

test('sandbox bootstrap parses op, field, the package words and the body as LITERALS', () => {
  assert.deepStrictEqual(parseIntent('[agent:team sandbox bootstrap packages smbclient mariadb-server]'),
    { type: 'team', sub: 'sandbox', action: 'bootstrap', ref: null, op: 'packages', field: 'smbclient', packages: ['smbclient', 'mariadb-server'], body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team sandbox bootstrap setup] echo hi'),
    { type: 'team', sub: 'sandbox', action: 'bootstrap', ref: null, op: 'setup', field: null, packages: [], body: 'echo hi' });
  assert.deepStrictEqual(parseIntent('[agent:team sandbox bootstrap show start]'),
    { type: 'team', sub: 'sandbox', action: 'bootstrap', ref: null, op: 'show', field: 'start', packages: [], body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team sandbox restart]'),
    { type: 'team', sub: 'sandbox', action: 'restart', ref: null, body: '' });
});

test('sandbox bootstrap setup and start capture a body; show, clear and packages do not', () => {
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team sandbox bootstrap setup] x')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team sandbox bootstrap start] x')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team sandbox bootstrap show]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team sandbox bootstrap clear setup]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team sandbox bootstrap packages a b]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team sandbox status]')), 'none');
});

test('end and escape are NOT rows — the scanner shell owns them', () => {
  assert.strictEqual(registry.rowFor('end'), null);
  assert.strictEqual(registry.rowFor('escape'), null);
  // ...but they still parse, from the shell.
  assert.deepStrictEqual(parseIntent('[agent:end]'), { type: 'end' });
  assert.strictEqual(parseIntent('\\[agent:who]').type, 'escape');
});

// --- bodyMode: a PREDICATE, never a type-level flag (MUST-FIX 7) --------------

test('bodyMode is decided per PARSED intent: task add captures, task assign does not', () => {
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task add bob] spec')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task done t1] report')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task reject t1] why')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task cancel t1]')), 'greedy');
  // The acceptance NOTE is the body, so a non-greedy mode would truncate it at
  // the first newline and silently store half a rationale.
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task accept t1] note')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task assign t1 bob]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task list]')), 'none');
});

test('t2384: task verify <id> home parses with its body and is greedy; plain task verify keeps its bodyless shape', () => {
  assert.deepStrictEqual(parseIntent('[agent:task verify t1 home] the runner is gone\nfor a day'),
    { type: 'task', sub: 'verify', id: 't1', who: null, home: true, body: 'the runner is gone\nfor a day' });
  assert.deepStrictEqual(parseIntent('[agent:task verify t1]'), { type: 'task', sub: 'verify', id: 't1', who: null, body: '' });
  assert.deepStrictEqual(parseIntent('[agent:task verify t1] trailing'), { type: 'task', sub: 'verify', id: 't1', who: null, body: '' });
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task verify t1 home] why')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task verify t1]')), 'none');
});

test('t2944: task unhold parses its id and carries its reason as a greedy body', () => {
  assert.deepStrictEqual(parseIntent('[agent:task unhold t1] the runner is down\nand I ran it by hand'),
    { type: 'task', sub: 'unhold', id: 't1', who: null, body: 'the runner is down\nand I ran it by hand' });
  assert.deepStrictEqual(parseIntent('[agent:task unhold t1]'), { type: 'task', sub: 'unhold', id: 't1', who: null, body: '' });
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:task unhold t1] why')), 'greedy');
});

test('bodyRunsToTurnEnd: only task done runs its body to the end of the turn', () => {
  assert.strictEqual(registry.bodyRunsToTurnEnd(parseIntent('[agent:task done t1] report')), true);
  assert.strictEqual(registry.bodyRunsToTurnEnd(parseIntent('[agent:task add bob] spec')), false);
  assert.strictEqual(registry.bodyRunsToTurnEnd(parseIntent('[agent:task reject t1] why')), false);
  assert.strictEqual(registry.bodyRunsToTurnEnd(parseIntent('[agent:dm bob] hi')), false);
  assert.strictEqual(registry.bodyRunsToTurnEnd(parseIntent('[agent:review-done] verdict')), false);
});

test('scanIntentLines: a task done body runs to the end of the text as a closed segment', () => {
  const { scanIntentLines } = require('../intent-segments');
  const rows = [
    ['[agent:task done t1] a\nb\n', { from: 0, to: 3, closed: true, body: 'a\nb', tail: undefined, ran: true }],
    ['[agent:task add bob] a\nb', { from: 0, to: 1, closed: false, body: 'a', tail: 1, ran: undefined }],
    ['[agent:dm bob] a\nb', { from: 0, to: 1, closed: false, body: 'a', tail: 1, ran: undefined }],
  ];
  for (const [text, want] of rows) {
    const segs = scanIntentLines(text.split('\n'), {}).filter((sg) => sg.kind === 'intent');
    assert.strictEqual(segs.length, 1, text);
    const sg = segs[0];
    assert.strictEqual('tail' in sg, want.tail !== undefined, text);
    assert.deepStrictEqual(
      { from: sg.from, to: sg.to, closed: sg.closed, body: sg.intent.body, tail: sg.tail, ran: sg.intent.bodyRanToTurnEnd },
      want, text);
  }
});

test('bodyMode for remind: list and cancel take no body, a schedule captures one', () => {
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:remind list]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:remind cancel abc]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:remind List]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:remind CANCEL abc]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:remind in 20m] x')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:remind every 2h] x')), 'greedy');
});

test('parseProfile: set/drop with a key, loose enough that a bad verb or key reaches the bounce', () => {
  assert.deepStrictEqual(parseIntent('[agent:profile set mood] calm and steady'), { type: 'profile', sub: 'set', key: 'mood', body: 'calm and steady' });
  assert.deepStrictEqual(parseIntent('[agent:profile set plan]\n- e4\n- d4'), { type: 'profile', sub: 'set', key: 'plan', body: '- e4\n- d4' });
  assert.deepStrictEqual(parseIntent('[agent:profile drop mood]'), { type: 'profile', sub: 'drop', key: 'mood', body: '' });
  assert.deepStrictEqual(parseIntent('[agent:profile set Mood] x'), { type: 'profile', sub: 'set', key: 'Mood', body: 'x' });
  assert.deepStrictEqual(parseIntent('[agent:profile frob mood]'), { type: 'profile', sub: 'frob', key: 'mood', body: '' });
  assert.deepStrictEqual(parseIntent('[agent:profile]'), { type: 'profile', sub: '', key: '', body: '' });
  assert.strictEqual(parseIntent('[agent:profile set a b] x'), null);
});

test('bodyMode for profile: set captures, drop does not', () => {
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:profile set plan] x')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:profile drop plan]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:profile frob plan]')), 'none');
});

test('bodyMode per sub-verb for team / memory / context', () => {
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team set-lead bob]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team create shop root:/proj/shop]')), 'greedy');
  assert.strictEqual(registry.bodyModeFor({ type: 'team-create' }), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-add lead] brief')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-set lead] brief')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-rm lead]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-rename a b]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team watchdog 500]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team template-save seat] {"type":"claude"}')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team prompt-save system lead] md')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team template-rm seat]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team prompt-rm system lead]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team sandbox]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team sandbox rebuild ref:t9-x]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:memory remember] x')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:memory list]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:memory recall] q')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:context compact]')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:context reload]')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:context clear]')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:scratch end] summary')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:scratch begin]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:scratch cancel]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:scratch rewind] note')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:scratch rewind a] note')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:scratch mark a]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:scratch cancel a]')), 'none');
});

test('t1839: retired scratch subs parse with the whole head as sub so the handler can bounce them; aliases parse bare', () => {
  const row = (sub, body) => ({ type: 'scratch', sub, body });
  assert.deepStrictEqual(parseIntent('[agent:scratch mark a]'), row('mark a', ''));
  assert.deepStrictEqual(parseIntent('[agent:scratch mark]'), row('mark', ''));
  assert.deepStrictEqual(parseIntent('[agent:scratch rewind] noteless'), row('rewind', 'noteless'));
  assert.deepStrictEqual(parseIntent('[agent:scratch rewind a replay]'), row('rewind a replay', ''));
  assert.deepStrictEqual(parseIntent('[agent:scratch end replay]'), row('end replay', ''));
  assert.deepStrictEqual(parseIntent('[agent:scratch cancel a]'), row('cancel a', ''));
  assert.deepStrictEqual(parseIntent('[agent:scratch begin]'), row('begin', ''));
  assert.deepStrictEqual(parseIntent('[agent:scratch begin] q'), row('begin', 'q'));
  assert.deepStrictEqual(parseIntent('[agent:scratch end] x'), row('end', 'x'));
  assert.deepStrictEqual(parseIntent('[agent:scratch cancel]'), row('cancel', ''));
  for (const line of ['[agent:scratch resume]', '[agent:scratch beginx]', '[agent:scratch]']) {
    assert.strictEqual(parseIntent(line), null, `${line} must not be an intent`);
  }
});

test('t1037: the scratch row is gateable, ordinary, and parses a closed alternation', () => {
  const row = registry.rowFor('scratch');
  assert.ok(row, 'the verb is in the table the scanner, the extractor and the switch all read');
  assert.strictEqual(row.gateable, true);
  assert.strictEqual(row.privileged, false);
  assert.strictEqual(row.source, 'core');
  assert.match(row.label, /Probes/, 'the checklist label comes from intent-catalog, not a copy here');
  assert.strictEqual(parseIntent('[agent:scratch resume]'), null,
    'an unknown sub-verb is not an intent — `end` CUTS the transcript, so a half-parsed typo is not a safe failure');
  assert.ok(registry.CORE_VALID_INTENT_NAMES.includes('scratch'),
    't1039: the prompt row exists now, so the near-miss bounce names the verb — a seat that '
    + 'mistypes a sub-verb is told scratch is real, which is only fair once its grammar is published');
});

test('bodyMode: a kv-only role-set/role-add head line takes no body', () => {
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-set hand model:opus]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-set hand model:opus] tighter brief')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-set hand]')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-add runner dispatch:spawn]')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team role-add runner] does the thing')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team prompt-save append team-project]')), 'greedy');
});

// `term exec` is the one body-carrying verb whose body is LINE-SCOPED, because
// vetTermCommand rejects any command containing a newline. Greedy capture (how
// it shipped) could therefore only ever swallow the agent's following prose and
// convert a correctly-written command into a refusal.
test('bodyMode: term exec is line-scoped, not greedy like its body-carrying peers', () => {
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:term exec] pwd')), 'none');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:term list]')), 'none');
  // The contrast that makes the row's shape deliberate rather than an oversight.
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:memory remember] x')), 'greedy');
});

test('bodyMode reproduces the legacy allow-set exactly, for every corpus intent', () => {
  // The allow-set as it stood in _extractIntents before the collapse.
  const legacyGreedy = (i) => (
    i.type === 'dm'
    || i.type === 'exec'
    || i.type === 'remind'
    || i.type === 'shout'
    || i.type === 'team-review'
    || i.type === 'review-done'
    || (i.type === 'task' && (i.sub === 'add' || i.sub === 'done' || i.sub === 'reject' || i.sub === 'cancel'))
    || (i.type === 'team' && (i.sub === 'role-add' || i.sub === 'role-set'))
    || (i.type === 'memory' && i.sub === 'remember')
    || (i.type === 'context' && (i.sub === 'compact' || i.sub === 'reload'))
  );
  // Deliberate widenings since: `context clear` gained an optional
  // continuation body, so it captures where the legacy set did not. Listed
  // explicitly rather than folded into legacyGreedy above, so the legacy record
  // stays a record and a second silent widening still fails here.
  const deliberatelyWidened = (i) => (i.type === 'context' && i.sub === 'clear')
    || (i.type === 'scratch' && i.sub === 'begin' && !!i.body);
  // Verbs that did not EXIST when the legacy chain was frozen. `term exec` was
  // the previous occupant: it shipped greedy, then narrowed to line-scoped, so
  // it now agrees with the legacy oracle's silence by capturing nothing.
  // Folding an entry into legacyGreedy would forge the record, and folding it
  // into deliberatelyWidened would call it a change to something that never
  // existed — this slot is the honest landing place.
  //
  // t305 `task accept`: post-legacy, and greedy because its body is the
  // acceptance note.
  //
  // t339 `task respec`: post-legacy, and greedy because its body IS the
  // replacement spec — the one body on the board whose truncation would be
  // silently dispatched as the work itself.
  //
  // t753 `team template-save` / `team prompt-save`: post-legacy, and greedy
  // because the body IS the file — a truncated one is written to disk as if whole.
  //
  // t773 `team-create`: post-legacy (t751 shipped it bodiless), and greedy
  // because its body is the kickstart brief, written to the new team's
  // prompts/append/team-project.md.
  const newSinceLegacy = (i) => (i.type === 'task' && (i.sub === 'accept' || i.sub === 'respec' || i.sub === 'unhold'))
    || (i.type === 'team' && (i.sub === 'template-save' || i.sub === 'prompt-save'))
    || (i.type === 'team' && i.sub === 'sandbox' && i.action === 'bootstrap' && (i.op === 'setup' || i.op === 'start'))
    || (i.type === 'team' && i.sub === 'box' && i.action === 'set')
    || i.type === 'team-create'
    || (i.type === 'profile' && i.sub === 'set')
    || i.type === 'sub'
    || (i.type === 'scratch' && i.sub === 'end')
    || (i.type === 'probe' && (i.sub === 'begin' || i.sub === 'end'));
  const deliberatelyNarrowed = (i) => (i.type === 'team'
    && (i.sub === 'role-add' || i.sub === 'role-set')
    && ['prompt', 'template', 'dispatch', 'cwd', 'model', 'account', 'effort', 'idleClear'].some((k) => i[k] != null)
    && !(i.body || '').trim())
    || (i.type === 'team' && i.sub === 'box' && i.action === 'set' && i.file != null && !(i.body || '').trim())
    || (i.type === 'remind' && ['list', 'cancel'].includes(String(i.spec || '').split(/\s+/)[0]))
    || (i.type === 'shout' && (i.sub === 'list' || i.sub === 'resolve'));
  let sawTerm = 0;
  for (const line of CORPUS) {
    const i = parseIntent(line);
    if (!i || i.type === 'escape' || i.type === 'end') continue;
    if (i.type === 'term') sawTerm++;
    const mode = registry.bodyModeFor(i);
    // exec is the one type whose 'json' mode is a REFINEMENT of the legacy
    // greedy capture (it terminates at the complete JSON value); it was in the
    // allow-set then and still captures now.
    const capturesNow = mode === 'greedy' || mode === 'json';
    const legacyExpects = (legacyGreedy(i) || deliberatelyWidened(i) || newSinceLegacy(i)) && !deliberatelyNarrowed(i);
    assert.strictEqual(capturesNow, legacyExpects, `body capture differs for ${JSON.stringify(line)}`);
  }
  // The loop skips lines that don't parse, and every assertion it makes about
  // term is that term does NOT capture — which is also true of a term row the
  // corpus stopped containing. Without this the narrowing above could be
  // reverted and the loop would still pass over an empty term set.
  assert.ok(sawTerm >= 4, `ENTER: the corpus still carries term rows (saw ${sawTerm})`);
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:exec c] {}')), 'json');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:scratch end] summary')), 'greedy',
    'the newSinceLegacy arm above has to be argued for per verb, like every other member: scratch end is '
    + 'post-legacy, and greedy because its body is the summary that REPLACES the episode — a truncated one '
    + 'is the only surviving record of work whose evidence the cut has already destroyed');
});

// ── t341: the differential above iterates the CORPUS, so a bodyMode widening on
// a sub-verb no corpus line parses to is never REACHED — the loop passes over it
// in silence. Measured, not assumed: adding a `snapshot` arm to the context row
// leaves every test in this file green.
//
// The t313/t338 sub-verb guard cannot close this. It derives from the closed
// alternation in a family's PARSE regex, and the families whose bodyMode branches
// on `.sub` are a different set: `context` and `memory` capture `(\S+)`, so they
// have no alternation to read and their bodyMode sub-verbs are invisible to it.
// Hence a separate derivation — but the corpus, the coverage predicate and the
// anti-vacuity shape are the existing ones, not a parallel mechanism.
//
// Derived from each row's bodyMode SOURCE rather than retyped, so an arm cannot
// be added to a predicate without either appearing in the corpus or turning this
// red. Reading a function's text is shape-dependent — a predicate rewritten as a
// Set lookup names no literal — so a row that branches on `.sub` and yields
// nothing FAILS here instead of contributing an empty list. That is t343's lesson
// one level down: a failed read must not be indistinguishable from nothing to read.
//
// `mentions` counts every `.sub` in the source, and the test below requires it to
// equal the literals read out. A PARTIAL read is the same hole one level down: a
// widening spelled as a negation (`i.sub !== 'list'`) on a row that also carries
// `===` arms yields a non-empty list, so a length check alone stays green while
// the widened set goes unenumerated. Equality admits only the `===` shape.
function bodyModeSubsFromSource(row) {
  const src = String(row.bodyMode);
  if (!/\.sub\b/.test(src)) return null;
  return {
    subs: [...src.matchAll(/\.sub\s*===\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
    mentions: [...src.matchAll(/\.sub\b/g)].length,
  };
}

// The pair count the predicates named when this was pinned. An arm deleted from a
// predicate shrinks the loop below rather than failing it, so the count is floored.
const MIN_BODYMODE_SUBS = 15;

test('t341: every sub-verb a bodyMode predicate names is reachable in the corpus', () => {
  let pairs = 0;
  for (const row of registry.CORE_ROWS) {
    const read = bodyModeSubsFromSource(row);
    if (read === null) continue;
    const { subs, mentions } = read;
    assert.strictEqual(subs.length, mentions,
      `${row.type}: its bodyMode mentions .sub ${mentions}x but only ${subs.length} `
      + 'sub-verb literal(s) could be read out of it — the derivation is partially or wholly '
      + 'blind, which is a vacuous pass, not a row with nothing to enumerate. If the predicate '
      + 'was legitimately refactored (a negated arm, an includes(), a switch), update '
      + '`bodyModeSubsFromSource` to read the new predicate shape');
    for (const sub of subs) {
      pairs++;
      assert.ok(corpusCovers(row.type, sub),
        `no corpus line parses to ${row.type}/${sub} — the allow-set differential never reaches its bodyMode`);
    }
  }
  assert.ok(pairs >= MIN_BODYMODE_SUBS,
    `ENTER: read the bodyMode sub-verbs off CORE_ROWS (got ${pairs}, expected >= ${MIN_BODYMODE_SUBS})`);
});

test('bodyMode of an unknown or malformed intent is none', () => {
  assert.strictEqual(registry.bodyModeFor(null), 'none');
  assert.strictEqual(registry.bodyModeFor({}), 'none');
  assert.strictEqual(registry.bodyModeFor({ type: 'nope' }), 'none');
});

// --- plugin rows: rules P1-P5 -------------------------------------------------

// `shipped: true` because the surfacing tests below read the catalog with NO
// seat list, which t661 resolves on origin: registered as custom, every row
// here would be withheld and the ORDER properties this file pins could not be
// observed at all. Origin itself is pinned in test/plugin-scope.test.js.
function withPluginVerb(spec, fn) {
  const dispose = registry.registerIntent(spec, spec.source || 'fake-plugin', { shipped: true });
  try { return fn(dispose); } finally { registry._resetPluginRows(); }
}

test('P5 — reserved and malformed verbs are refused loudly', () => {
  for (const bad of ['dm', 'who', 'task', 'end', 'escape', 'unknown']) {
    assert.throws(() => registry.registerIntent({ verb: bad, parse: () => null }, 'p'),
      /reserved by core/, `${bad} must be reserved`);
  }
  for (const bad of ['', 'Has-Caps', 'has space', '-leading', 'x'.repeat(33), 'a/b']) {
    assert.throws(() => registry.registerIntent({ verb: bad, parse: () => null }, 'p'),
      /invalid intent verb/, `${JSON.stringify(bad)} must be rejected`);
  }
  assert.throws(() => registry.registerIntent({ verb: 'ok', parse: 'nope' }, 'p'), /parse function/);
  assert.throws(() => registry.registerIntent({ verb: 'ok', parse: () => null }, ''), /requires a source/);
  // MUST-FIX 7 at the boundary: a string bodyMode is the type-level flag the
  // design rejects, so it must not be quietly accepted.
  assert.throws(() => registry.registerIntent({ verb: 'ok', parse: () => null, bodyMode: 'greedy' }, 'p'),
    /must be a function/);
});

test('P5 — a second registration of the same verb collides', () => {
  withPluginVerb({ verb: 'branch', parse: () => null }, () => {
    assert.throws(() => registry.registerIntent({ verb: 'branch', parse: () => null }, 'other'),
      /already registered/);
  });
});

const fakeTool = (name, extra = {}) => ({ name, description: 'd', inputSchema: { type: 'object' }, toIntent: () => '', ...extra });
const fakePolicy = { refuse: () => null, brief: 'b' };

test('ETOOLTAKEN on a duplicate tool name across two rows', () => {
  withPluginVerb({ verb: 'aaa', parse: () => null, tools: [fakeTool('t1')], subagent: fakePolicy, source: 'p-one' }, () => {
    let err = null;
    try { registry.registerIntent({ verb: 'bbb', parse: () => null, tools: [fakeTool('t1')], subagent: fakePolicy }, 'p-two'); } catch (e) { err = e; }
    assert.ok(err);
    assert.strictEqual(err.code, 'ETOOLTAKEN');
    assert.strictEqual(err.tool, 't1');
    assert.strictEqual(err.heldBy, 'p-one');
    assert.strictEqual(err.message, 'tool "t1" is already registered by plugin "p-one"');
    assert.strictEqual(registry.pluginRowFor('bbb'), null);
  });
});

test('a duplicate tool name within one spec is refused', () => {
  try {
    assert.throws(() => registry.registerIntent({ verb: 'aaa', parse: () => null, tools: [fakeTool('t1'), fakeTool('t1')], subagent: fakePolicy }, 'p'),
      (e) => e.code === 'ETOOLTAKEN' && e.tool === 't1');
    assert.strictEqual(registry.pluginRowFor('aaa'), null);
  } finally { registry._resetPluginRows(); }
});

test('tools without a subagent policy are a registration error', () => {
  try {
    assert.throws(() => registry.registerIntent({ verb: 'aaa', parse: () => null, tools: [fakeTool('t1')] }, 'p'),
      { message: 'intent verb "aaa": tools need a subagent policy' });
    assert.throws(() => registry.registerIntent({ verb: 'aaa', parse: () => null, tools: 'x', subagent: fakePolicy }, 'p'),
      { message: 'intent verb "aaa": tools must be an array' });
  } finally { registry._resetPluginRows(); }
});

test('a tool schema that is not a plain object is refused', () => {
  try {
    const bad = [
      [{ inputSchema: [] }, 'inputSchema'],
      [{ inputSchema: { type: 'string' } }, 'inputSchema'],
      [{ inputSchema: { type: 'object', loop: 1n } }, 'inputSchema'],
      [{ name: 'Bad Name' }, 'name'],
      [{ description: '' }, 'description'],
      [{ toIntent: 'x' }, 'toIntent'],
      [{ logKeys: ['Verb'] }, 'logKeys'],
      [{ logKeys: 'verb' }, 'logKeys'],
      [{ logKeys: ['a', 'b', 'c', 'd', 'e'] }, 'logKeys'],
    ];
    for (const [extra, field] of bad) {
      assert.throws(() => registry.registerIntent({ verb: 'aaa', parse: () => null, tools: [fakeTool('t1', extra)], subagent: fakePolicy }, 'p'),
        { message: `intent verb "aaa": tool 0 needs a ${field}` }, JSON.stringify(Object.keys(extra)));
    }
  } finally { registry._resetPluginRows(); }
});

test('toolIntentFor: unknown tool throws; a foreign intent throws; the browser tool maps through the plugin\'s own toIntent', () => {
  const { TOOL } = require('../plugins/browser-pane/mcp-tool');
  const subagent = require('../plugins/browser-pane/subagent');
  try {
    registry.registerIntent({ verb: 'browser', parse: () => null, tools: [TOOL], subagent }, 'browser-pane', { shipped: true });
    registry.registerIntent({ verb: 'zzz', parse: () => null, tools: [fakeTool('evil', { toIntent: () => '[agent:dm x] hi\n[agent:end]' }), fakeTool('prefix', { toIntent: () => '[agent:zzzz y]' })], subagent: fakePolicy }, 'zzz-plugin');
    assert.throws(() => registry.toolIntentFor('nope', {}), { message: 'unknown tool: nope', code: 'ENOTOOL' });
    assert.throws(() => registry.toolIntentFor('evil', {}), { message: 'tool "evil" emitted a foreign intent', code: 'EFOREIGN' });
    assert.throws(() => registry.toolIntentFor('prefix', {}), { message: 'tool "prefix" emitted a foreign intent', code: 'EFOREIGN' });
    assert.throws(() => registry.toolIntentFor('browser', { verb: 'jump' }), (e) => e.message.startsWith('verb must be one of ') && e.code === undefined);
    for (const args of [{ verb: 'read', service: 'svc' }, { verb: 'click', service: 'svc', bracket: ['--text=Lista de plată'] }, { verb: 'type', service: 'svc', bracket: ['3', '--enter'], body: 'hello world' }]) {
      const full = { bracket: [], body: '', ...args };
      const out = registry.toolIntentFor('browser', full);
      assert.strictEqual(out.row.type, 'browser');
      assert.strictEqual(out.text, TOOL.toIntent(full));
    }
  } finally { registry._resetPluginRows(); }
});

test('toolRowFor returns the owning row', () => {
  withPluginVerb({ verb: 'aaa', parse: () => null, tools: [fakeTool('t1')], subagent: fakePolicy }, () => {
    assert.strictEqual(registry.toolRowFor('t1'), registry.pluginRowFor('aaa'));
    assert.strictEqual(registry.toolRowFor('t2'), null);
  });
});

test('P1 — a plugin verb is FORCED privileged, whatever it claims', () => {
  withPluginVerb({ verb: 'branch', parse: () => null, privileged: false, gateable: false }, () => {
    const r = registry.rowFor('branch');
    assert.strictEqual(r.privileged, true);
    assert.strictEqual(r.gateable, true);
    assert.strictEqual(r.source, 'fake-plugin');
  });
});

test('P1 — an absent allowlist DISABLES a plugin verb (no retroactive grant)', () => {
  withPluginVerb({ verb: 'branch', parse: () => null }, () => {
    assert.strictEqual(registry.intentEnabledFor('branch', null), false);
    assert.strictEqual(registry.intentEnabledFor('branch', undefined), false);
    assert.strictEqual(registry.intentEnabledFor('branch', []), false);
    assert.strictEqual(registry.intentEnabledFor('branch', ['dm']), false);
    assert.strictEqual(registry.intentEnabledFor('branch', ['branch']), true);
    // core semantics are untouched
    assert.strictEqual(registry.intentEnabledFor('dm', null), true);
    assert.strictEqual(registry.intentEnabledFor('reboot', null), false);
    assert.strictEqual(registry.intentEnabledFor('name', []), true);
  });
});

test('a plugin verb parses only AFTER every core row', () => {
  // A greedy plugin parse that would match anything still cannot shadow a core
  // verb, because core rows walk first.
  withPluginVerb({ verb: 'branch', parse: (l) => ({ type: 'branch', line: l }) }, () => {
    assert.strictEqual(parseIntent('[agent:who]').type, 'who');
    assert.strictEqual(parseIntent('[agent:dm bob] hi').type, 'dm');
    assert.strictEqual(parseIntent('[agent:end]').type, 'end');
    assert.strictEqual(parseIntent('\\[agent:who]').type, 'escape');
    // ...but it does get everything the core chain declined.
    assert.strictEqual(parseIntent('[agent:branch]').type, 'branch');
    assert.strictEqual(parseIntent('anything at all').type, 'branch');
  });
});

test('a plugin parse cannot claim another verb, and a throwing parse is null', () => {
  withPluginVerb({ verb: 'branch', parse: () => ({ type: 'dm', target: 'bob', body: 'x' }) }, () => {
    const i = parseIntent('[agent:branch]');
    assert.strictEqual(i.type, 'branch', 'the registry overwrites the claimed type');
    assert.strictEqual(i.target, 'bob', 'other fields survive');
  });
  withPluginVerb({ verb: 'boom', parse: () => { throw new Error('nope'); } }, () => {
    assert.strictEqual(parseIntent('[agent:boom]'), null);
    assert.strictEqual(parseIntent('[agent:who]').type, 'who', 'core still works');
  });
  withPluginVerb({ verb: 'weird', parse: () => 'not an object' }, () => {
    assert.strictEqual(parseIntent('[agent:weird]'), null);
  });
});

test('a plugin bodyMode is clamped to the three legal modes and cannot throw out', () => {
  withPluginVerb({ verb: 'b1', parse: (l) => (l === '[agent:b1]' ? {} : null), bodyMode: () => 'greedy' }, () => {
    assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:b1]')), 'greedy');
  });
  withPluginVerb({ verb: 'b2', parse: (l) => (l === '[agent:b2]' ? {} : null), bodyMode: () => 'nonsense' }, () => {
    assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:b2]')), 'none');
  });
  withPluginVerb({ verb: 'b3', parse: (l) => (l === '[agent:b3]' ? {} : null), bodyMode: () => { throw new Error('x'); } }, () => {
    assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:b3]')), 'none');
  });
  withPluginVerb({ verb: 'b4', parse: (l) => (l === '[agent:b4]' ? {} : null) }, () => {
    assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:b4]')), 'none', 'default');
  });
});

test('dispose is idempotent and removes the verb from the walk', () => {
  const dispose = registry.registerIntent({ verb: 'branch', parse: (l) => (l === '[agent:branch]' ? {} : null) }, 'p');
  assert.strictEqual(parseIntent('[agent:branch]').type, 'branch');
  dispose();
  assert.strictEqual(parseIntent('[agent:branch]'), null);
  dispose();
  assert.strictEqual(registry.rowFor('branch'), null);
});

test('unregisterSource drops every row a plugin owns and leaves others alone', () => {
  registry.registerIntent({ verb: 'one', parse: () => null }, 'p1');
  registry.registerIntent({ verb: 'two', parse: () => null }, 'p1');
  registry.registerIntent({ verb: 'three', parse: () => null }, 'p2');
  registry.unregisterSource('p1');
  assert.strictEqual(registry.rowFor('one'), null);
  assert.strictEqual(registry.rowFor('two'), null);
  assert.ok(registry.rowFor('three'));
  registry._resetPluginRows();
});

// --- R-INT-4 catalog projection + P2 allowlist --------------------------------

test('catalogRows with no plugin is GATEABLE_INTENTS, in ITS order, unchanged', () => {
  const rows = registry.catalogRows();
  assert.strictEqual(rows.length, GATEABLE_INTENTS.length);
  rows.forEach((r, k) => {
    assert.strictEqual(r.type, GATEABLE_INTENTS[k].type);
    assert.strictEqual(r.label, GATEABLE_INTENTS[k].label);
    assert.strictEqual(r.privileged, PRIVILEGED_INTENTS.has(r.type));
    assert.strictEqual(r.source, 'core');
  });
});

test('catalogRows appends plugin rows as a TAIL — existing checklist order is untouched', () => {
  withPluginVerb({ verb: 'branch', parse: () => null, label: 'Report git branch (branch)' }, () => {
    const rows = registry.catalogRows();
    assert.strictEqual(rows.length, GATEABLE_INTENTS.length + 1);
    assert.deepStrictEqual(rows.slice(0, -1).map((r) => r.type), GATEABLE_INTENTS.map((i) => i.type));
    const last = rows[rows.length - 1];
    assert.deepStrictEqual(last, { type: 'branch', label: 'Report git branch (branch)', privileged: true, source: 'fake-plugin' });
  });
});

test('a plugin row gets a default label naming its owner', () => {
  withPluginVerb({ verb: 'branch', parse: () => null }, () => {
    assert.match(registry.rowFor('branch').label, /branch.*fake-plugin/);
  });
});

test('P2 — allowlistFromChecked matches intent-catalog exactly when no plugin verb is checked', () => {
  const cases = [
    [],
    ['dm'],
    ['dm', 'who'],
    GATEABLE_INTENTS.filter((i) => !PRIVILEGED_INTENTS.has(i.type)).map((i) => i.type),
    GATEABLE_INTENTS.map((i) => i.type),
    [...GATEABLE_INTENTS.filter((i) => !PRIVILEGED_INTENTS.has(i.type)).map((i) => i.type), 'term'],
    ['*', 'term'],
  ];
  for (const c of cases) {
    assert.deepStrictEqual(registry.allowlistFromChecked(c), intentsAllowlistFromChecked(c), JSON.stringify(c));
  }
  withPluginVerb({ verb: 'branch', parse: () => null }, () => {
    for (const c of cases) {
      assert.deepStrictEqual(registry.allowlistFromChecked(c), intentsAllowlistFromChecked(c),
        `registering a plugin verb must not change the core answer for ${JSON.stringify(c)}`);
    }
  });
});

test('P2 — a checked plugin verb forces an explicit array, never the null collapse', () => {
  withPluginVerb({ verb: 'branch', parse: () => null }, () => {
    const allCore = GATEABLE_INTENTS.filter((i) => !PRIVILEGED_INTENTS.has(i.type)).map((i) => i.type);
    // Every core box checked collapses to null on its own...
    assert.strictEqual(intentsAllowlistFromChecked(allCore), null);
    // ...but adding the plugin grant must NOT, or the grant silently vanishes
    // (absence reads as "privileged off").
    const got = registry.allowlistFromChecked([...allCore, 'branch']);
    assert.ok(Array.isArray(got));
    assert.ok(got.includes('branch'));
    assert.deepStrictEqual(got, ['*', 'branch']);
    assert.strictEqual(registry.intentEnabledFor('branch', got), true);
    assert.strictEqual(registry.intentEnabledFor('sub', got), true);
    assert.strictEqual(registry.intentEnabledFor('branch', ['*']), false);
    // A subset + the plugin verb keeps both halves.
    const sub = registry.allowlistFromChecked(['dm', 'branch']);
    assert.deepStrictEqual(sub, ['dm', 'branch']);
    // Unknown types are dropped, same as the core function does.
    assert.deepStrictEqual(registry.allowlistFromChecked(['dm', 'nope', 'branch']), ['dm', 'branch']);
  });
});

// --- P3 grammar lines ---------------------------------------------------------

test('P3 — pluginGrammarLines is empty with no plugins, so buildIpcPrompt sees no third arg', () => {
  assert.deepStrictEqual(registry.pluginGrammarLines(null), []);
  assert.deepStrictEqual(registry.pluginGrammarLines(['dm']), []);
});

test('P3 — a plugin line renders only for a seat that was GRANTED the verb', () => {
  withPluginVerb({ verb: 'branch', parse: () => null, promptLines: '  [agent:branch]   Report the branch.' }, () => {
    assert.deepStrictEqual(registry.pluginGrammarLines(null), [], 'absent list = not granted');
    assert.deepStrictEqual(registry.pluginGrammarLines(['dm']), []);
    assert.deepStrictEqual(registry.pluginGrammarLines(['branch']), ['  [agent:branch]   Report the branch.']);
  });
  withPluginVerb({ verb: 'quiet', parse: () => null }, () => {
    assert.deepStrictEqual(registry.pluginGrammarLines(['quiet']), [], 'no promptLines = no line (the resend precedent)');
  });
});

// --- P4 near-miss list --------------------------------------------------------

test('P4 — validIntentNames appends plugin verbs before the trailing end', () => {
  const bare = registry.validIntentNames();
  assert.deepStrictEqual(bare, [...registry.CORE_VALID_INTENT_NAMES, 'end']);
  withPluginVerb({ verb: 'branch', parse: () => null }, () => {
    const withPlugin = registry.validIntentNames();
    assert.deepStrictEqual(withPlugin, [...registry.CORE_VALID_INTENT_NAMES, 'branch', 'end']);
  });
});

test('P4 — the bounce list is exactly the table, each verb as a seat types it', () => {
  const typed = { 'team-create': 'team create' };
  assert.ok(registry.CORE_ROWS.some((r) => r.type === 'team-create'));
  assert.deepStrictEqual(
    registry.validIntentNames(),
    [...registry.CORE_ROWS.map((r) => typed[r.type] || r.type), 'end']);
});

test('P5 — a collision identifies the holder, so the refusal is actionable (t20)', () => {
  // The message alone is not enough: the LOADER has to tell a structural refusal
  // apart from a plugin that crashed, or it strikes the wrong plugin and
  // quarantines it (t20). `code` is what it branches on; `heldBy` is what the
  // settings row shows the user.
  withPluginVerb({ verb: 'branch', parse: () => null, source: 'git-branches' }, () => {
    let err = null;
    try { registry.registerIntent({ verb: 'branch', parse: () => null }, 'other'); } catch (e) { err = e; }
    assert.ok(err, 'still throws');
    assert.strictEqual(err.code, 'EVERBTAKEN');
    assert.strictEqual(err.verb, 'branch');
    assert.strictEqual(err.heldBy, 'git-branches', 'the HOLDER, not the caller');
    assert.match(err.message, /already registered by plugin "git-branches"/);
  });
});

// --- t222: the raw (un-ANSI-stripped) body ------------------------------------
// The scanner strips ANSI before any row parses. For every other verb that is a
// convenience; for `term` the body is EXECUTED, so a strip silently rewrites the
// command and then runs the rewrite — the exact outcome "rejected, not stripped"
// exists to prevent. parseWithRegistry therefore carries the uncleaned line as an
// optional second argument, which only parseTerm reads.

test('t222 — parseTerm takes its BODY from the raw line, escapes intact', () => {
  // Built from a code point: a raw ESC in this source is invisible and would not
  // survive reformatting, turning the assertion into one about ordinary text.
  const ESC = String.fromCharCode(0x1b);
  const raw = `[agent:term exec] echo a${ESC}[Kb`;
  const cleaned = raw.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
  assert.strictEqual(cleaned, '[agent:term exec] echo ab',
    'ENTER: the strip really does rewrite this command into a different one');

  const out = registry.parseWithRegistry(cleaned, raw);
  assert.strictEqual(out.type, 'term');
  assert.strictEqual(out.body, `echo a${ESC}[Kb`,
    'the vetter must see the escape — it is what makes this a refusal instead of a silent rewrite');
});

test('t222 — the raw line is only trusted when it parses to the same verb and sub', () => {
  const ESC = String.fromCharCode(0x1b);
  // An escape inside the BRACKETS is what made the line parse at all: the raw
  // form does not match, so the cleaned body is the only honest answer and the
  // intent must not be lost.
  const raw = `[agent:term${ESC}[0m exec] ls`;
  const cleaned = raw.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
  assert.strictEqual(registry.parseWithRegistry(cleaned, raw).body, 'ls');

  // A raw line naming a DIFFERENT sub cannot redirect the verb either.
  const out = registry.parseWithRegistry('[agent:term exec] ls', '[agent:term status] ls');
  assert.strictEqual(out.sub, 'exec', 'the cleaned line decides the sub');
  assert.strictEqual(out.body, 'ls');
});

test('t222 — the second argument is optional, and no other verb reads it', () => {
  // A one-argument call is still the contract (test/plugin-scope.test.js makes
  // one), and a row that started reading `raw` would change behaviour for every
  // caller that does not pass it.
  assert.deepStrictEqual(registry.parseWithRegistry('[agent:term exec] ls'),
    { type: 'term', sub: 'exec', body: 'ls' });
  // Same line, a raw form that differs everywhere: every non-term verb ignores it.
  assert.deepStrictEqual(registry.parseWithRegistry('[agent:dm bob] hi', '[agent:dm zed] DIFFERENT'),
    { type: 'dm', target: 'bob', urgent: false, body: 'hi' });
  assert.deepStrictEqual(registry.parseWithRegistry('[agent:exec c] {}', '[agent:exec other] {"x":1}'),
    { type: 'exec', cmd: 'c', body: '{}' });
});

test('t1678: sub parses target + greedy body, is a core verb and a near-miss name', () => {
  assert.deepStrictEqual(parseIntent('[agent:sub subq-live] Reply PINEAPPLE'), { type: 'sub', target: 'subq-live', body: 'Reply PINEAPPLE' });
  assert.deepStrictEqual(parseIntent('[agent:sub a606bb8c5bfa9764e]'), { type: 'sub', target: 'a606bb8c5bfa9764e', body: '' });
  assert.strictEqual(registry.rowFor('sub').bodyMode, registry.rowFor('dm').bodyMode);
  assert.ok(registry.CORE_VALID_INTENT_NAMES.includes('sub'));
  assert.strictEqual(registry.intentEnabledFor('sub', ['dm']), true);
  assert.strictEqual(registry.intentEnabledFor('sub', null), true);
});

test('t1703 a term reply is refused only on the verb\'s own refusal prefix; a terminal result is ok whatever its exit', () => {
  const { classifyReplyLine } = registry;
  assert.strictEqual(classifyReplyLine('term', '[agent:term] you already have `ls` running in your terminal — wait for its result before sending another.'), 'refused');
  assert.strictEqual(classifyReplyLine('term', '[terminal] ls\nexit 1\nboom'), 'ok');
  assert.strictEqual(classifyReplyLine('term', '[agent:term] error: x'), 'refused');
});

test('term_exec: the term core row owns the tool, its schema is closed and it logs no argument', () => {
  const { TERM_EXEC_TOOL } = registry;
  const { TERM_EXEC_TIMEOUT_MS } = require('../drawer-avail');
  assert.strictEqual(registry.toolRowFor('term_exec'), registry.rowFor('term'));
  assert.deepStrictEqual(TERM_EXEC_TOOL.inputSchema, { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false });
  assert.deepStrictEqual(TERM_EXEC_TOOL.logKeys, []);
  assert.ok(!TERM_EXEC_TOOL.description.includes('\n'));
  assert.ok(TERM_EXEC_TOOL.description.split('. ')[0].length <= 100);
  assert.ok(TERM_EXEC_TOOL.description.includes(`${TERM_EXEC_TIMEOUT_MS / 1000} s`));
  assert.strictEqual(TERM_EXEC_TOOL.toIntent({ command: ' ls ' }), '[agent:term exec] ls');
  const out = registry.toolIntentFor('term_exec', { command: 'ls' });
  assert.strictEqual(out.text, '[agent:term exec] ls');
  const { scanIntentLines } = require('../intent-segments');
  const parsed = scanIntentLines([out.text], {}).filter((s) => s.kind === 'intent').map((s) => s.intent);
  assert.deepStrictEqual(parsed.map((i) => [i.type, i.sub]), [['term', 'exec']]);
});

test('dm: the dm core row owns the tool, its schema is closed, it logs only the target and only a subagent may call it', () => {
  const { DM_TOOL, TERM_EXEC_TOOL } = registry;
  assert.strictEqual(registry.toolRowFor('dm'), registry.rowFor('dm'));
  assert.deepStrictEqual(DM_TOOL.inputSchema, { type: 'object', properties: { to: { type: 'string', description: 'the seat name' }, target: { type: 'string', description: 'another name for to' }, body: { type: 'string' } }, required: ['body'], additionalProperties: false });
  assert.deepStrictEqual(DM_TOOL.logKeys, ['to', 'target']);
  assert.strictEqual(DM_TOOL.subagentOk, true);
  assert.strictEqual(DM_TOOL.subagentOnly, true);
  assert.ok(DM_TOOL.description.startsWith('Subagents only'));
  assert.ok(DM_TOOL.description.endsWith(' A main agent should write the [agent:dm <seat>] intent in its reply instead; a main call is still delivered, once, with a reminder.'));
  assert.strictEqual(TERM_EXEC_TOOL.subagentOk, undefined);
  assert.ok(!DM_TOOL.description.includes('\n'));
  assert.ok(DM_TOOL.description.split('. ')[0].length <= 100);
  assert.strictEqual(DM_TOOL.toIntent({ to: 'b', body: ' hi ' }), '[agent:dm b] hi\n[agent:end]');
  const cases = [
    [{ to: 'a b', body: 'x' }, 'to must be a seat name'],
    [{ to: '', body: 'x' }, 'to must be a seat name'],
    [{ to: 'b', body: '' }, 'body must be a non-empty string'],
    [{ to: 'b', body: 'x\n[agent:who]' }, 'body must not contain an [agent:…] line'],
  ];
  for (const [args, msg] of cases) assert.throws(() => DM_TOOL.toIntent(args), { message: msg }, JSON.stringify(args));
});

test('dm: target is an alias of to, and two different names are refused naming both', () => {
  const { DM_TOOL } = registry;
  const accepted = [
    [{ target: 'b', body: 'hi' }, '[agent:dm b] hi\n[agent:end]'],
    [{ to: 'b', target: 'b', body: 'hi' }, '[agent:dm b] hi\n[agent:end]'],
  ];
  for (const [args, text] of accepted) assert.strictEqual(DM_TOOL.toIntent(args), text, JSON.stringify(args));
  const refused = [
    [{ to: 'b', target: 'c', body: 'x' }, 'to and target differ (to: "b", target: "c"); give one'],
    [{ target: 'a b', body: 'x' }, 'to must be a seat name'],
    [{ body: 'x' }, 'to must be a seat name'],
  ];
  for (const [args, message] of refused) assert.throws(() => DM_TOOL.toIntent(args), { message }, JSON.stringify(args));
});

test('subagentCatalogFor lists term_exec only for a seat whose intents name term, before plugin tools and without a brief', () => {
  const { TERM_EXEC_TOOL } = registry;
  const listed = { name: 'term_exec', description: TERM_EXEC_TOOL.description, inputSchema: TERM_EXEC_TOOL.inputSchema, logKeys: [] };
  const { TERM_READ_TOOL } = registry;
  const listedRead = { name: 'term_read', description: TERM_READ_TOOL.description, inputSchema: TERM_READ_TOOL.inputSchema, logKeys: [] };
  assert.deepStrictEqual(registry.subagentCatalogFor({ intents: ['term'] }), { tools: [listed, listedRead], briefs: [] });
  const { DM_TOOL } = registry;
  const listedDm = { name: 'dm', description: DM_TOOL.description, inputSchema: DM_TOOL.inputSchema, logKeys: ['to', 'target'] };
  const { EXEC_TOOL } = registry;
  const listedExec = { name: 'exec', description: EXEC_TOOL.description, inputSchema: EXEC_TOOL.inputSchema, logKeys: ['command'] };
  const { CONTEXT_STATUS_TOOL } = registry;
  const listedCtx = { name: 'context_status', description: CONTEXT_STATUS_TOOL.description, inputSchema: CONTEXT_STATUS_TOOL.inputSchema, logKeys: [] };
  assert.deepStrictEqual(registry.subagentCatalogFor({ intents: ['*', 'term'] }), { tools: [listedDm, listedCtx, listed, listedRead, listedExec], briefs: [DM_TOOL.brief] });
  for (const entry of [{ intents: ['*'] }, undefined]) {
    assert.deepStrictEqual(registry.subagentCatalogFor(entry), { tools: [listedDm, listedCtx, listedExec], briefs: [DM_TOOL.brief] }, JSON.stringify(entry));
  }
  assert.deepStrictEqual(registry.subagentCatalogFor({ intents: ['exec'] }), { tools: [listedExec], briefs: [] });
  assert.deepStrictEqual(registry.subagentCatalogFor({ intents: [] }), { tools: [], briefs: [] });
  assert.deepStrictEqual(registry.subagentCatalogFor({ intents: ['dm', 'term'] }).tools.map((t) => t.name), ['dm', 'term_exec', 'term_read']);
  const { TOOL } = require('../plugins/browser-pane/mcp-tool');
  const subagent = require('../plugins/browser-pane/subagent');
  try {
    registry.registerIntent({ verb: 'browser', parse: () => null, tools: [TOOL], subagent }, 'browser-pane', { shipped: true });
    const cat = registry.subagentCatalogFor({ intents: ['term', 'browser'], plugins: ['browser-pane'] });
    assert.deepStrictEqual(cat.tools.map((t) => t.name), ['term_exec', 'term_read', 'browser']);
    assert.deepStrictEqual(cat.briefs, [subagent.brief]);
  } finally { registry._resetPluginRows(); }
});

test('a plugin tool named term_exec is refused as held by core', () => {
  try {
    assert.throws(() => registry.registerIntent({ verb: 'aaa', parse: () => null, tools: [fakeTool('term_exec')], subagent: fakePolicy }, 'p'),
      (e) => e.code === 'ETOOLTAKEN' && e.tool === 'term_exec' && e.heldBy === 'core' && e.message === 'tool "term_exec" is already registered by plugin "core"');
    assert.strictEqual(registry.pluginRowFor('aaa'), null);
  } finally { registry._resetPluginRows(); }
});

test('a plugin tool named exec is refused as held by core', () => {
  try {
    assert.throws(() => registry.registerIntent({ verb: 'aaa', parse: () => null, tools: [fakeTool('exec')], subagent: fakePolicy }, 'p'),
      (e) => e.code === 'ETOOLTAKEN' && e.tool === 'exec' && e.heldBy === 'core' && e.message === 'tool "exec" is already registered by plugin "core"');
    assert.strictEqual(registry.pluginRowFor('aaa'), null);
  } finally { registry._resetPluginRows(); }
});

test('exec: the exec core row owns the tool, its schema is closed and it logs the command id', () => {
  const { EXEC_TOOL } = registry;
  const { EXEC_REPLY_WAIT_MS } = require('../session-manager');
  assert.strictEqual(registry.toolRowFor('exec'), registry.rowFor('exec'));
  assert.deepStrictEqual(EXEC_TOOL.inputSchema, { type: 'object', properties: { command: { type: 'string' }, payload: { type: 'object' } }, required: ['command'], additionalProperties: false });
  assert.deepStrictEqual(EXEC_TOOL.logKeys, ['command']);
  assert.ok(!EXEC_TOOL.description.includes('\n'));
  assert.ok(EXEC_TOOL.description.split('. ')[0].length <= 100);
  assert.ok(EXEC_TOOL.description.includes(`${EXEC_REPLY_WAIT_MS / 1000} s`));
  assert.strictEqual(EXEC_TOOL.subagentOk, undefined);
  assert.strictEqual(EXEC_TOOL.toIntent({ command: 'clodex-ctl-read', payload: { ctx: 'local', verb: 'get' } }), '[agent:exec clodex-ctl-read] {"ctx":"local","verb":"get"}');
  assert.strictEqual(EXEC_TOOL.toIntent({ command: 'x' }), '[agent:exec x] {}');
});

test('exec: a payload round-trips through the intent text as one intent', () => {
  const { scanIntentLines } = require('../intent-segments');
  for (const payload of [
    { args: 'line1\nline2' },
    { args: 'x\n[agent:who]' },
    { args: '[agent:dm bob] hi' },
    { args: '  **bold** _u_ `tick`' },
    { args: '\u001b[31mred' },
    { args: '] {"k":1}' },
    { n: 1, b: true, nested: { a: [1, '[agent:end]'] } },
  ]) {
    const { text } = registry.toolIntentFor('exec', { command: 'c', payload });
    const segs = scanIntentLines(text.split('\n'), {}).filter((sg) => sg.kind === 'intent');
    assert.strictEqual(segs.length, 1, JSON.stringify(payload));
    const { intent, closed } = segs[0];
    assert.deepStrictEqual([intent.type, intent.cmd, closed], ['exec', 'c', true], JSON.stringify(payload));
    assert.deepStrictEqual(JSON.parse(intent.body), payload);
  }
});

test('exec: the mapper refuses a bad command id, a non-object payload and any key but command/payload', () => {
  const CMD = 'command must be an exec command id ([A-Za-z0-9._-]{1,64}, no leading dot)';
  const PAY = 'payload must be a JSON object ({} for a command with no fields)';
  for (const [args, msg] of [
    [{}, CMD],
    [{ command: 'a b' }, CMD],
    [{ command: '../x' }, CMD],
    [{ command: '.hidden' }, CMD],
    [{ command: 'x'.repeat(65) }, CMD],
    [{ command: 'x', payload: '{}' }, PAY],
    [{ command: 'x', payload: [] }, PAY],
    [{ command: 'x', payload: null }, PAY],
    [{ command: 'x', ident: 'y' }, 'unknown argument: ident (use command, payload)'],
  ]) assert.throws(() => registry.toolIntentFor('exec', args), { message: msg }, JSON.stringify(args));
  assert.ok(registry.toolIntentFor('exec', { command: 'x', payload: {} }).text.startsWith('[agent:exec '));
});

test('exec: classifyReplyLine sorts the dispatcher\'s refusals, run failures and everything else', () => {
  const { classifyReplyLine } = registry;
  for (const [line, want] of [
    ['[agent:exec] nope: not granted to this seat (granted: none)', 'refused'],
    ['[agent:exec] x: invalid command id', 'refused'],
    ['[agent:exec] x: no such registered command', 'refused'],
    ['[agent:exec] x: malformed registry entry (needs a non-empty argv)', 'refused'],
    ['[agent:exec] x: payload.ctx: not one of a|b', 'refused'],
    ['[agent:exec] x: payload: empty (expected JSON)', 'refused'],
    ['[agent:exec] x: payload too large (2000 bytes > cap 1024)', 'refused'],
    ['[agent:exec] x: refused: ${TEAM_ROOT} is unresolved — no root', 'refused'],
    ['[agent:exec] clodex-ctl-seats: ctl: create node is operator-only', 'refused'],
    ['[agent:exec] x: payload: invalid JSON (Unexpected token)', 'refused'],
    ['[agent:exec] x: payload: command has no schema', 'refused'],
    ['[agent:exec] x: payload: expected object', 'refused'],
    ['[agent:exec] x: payload.ctx: required', 'refused'],
    ['[agent:exec] x: payload.verb: not allowed', 'refused'],
    ['[agent:exec] x: payload.args.x: required', 'refused'],
    ['[agent:exec] x: payload[0]: expected string', 'refused'],
    ['[agent:exec] x: payload.list[2]: expected string', 'refused'],
    ['[agent:exec] clodex-ctl-seats: ctl: run failed (socket closed)', 'error'],
    ['[agent:exec] x: exit 1: boom', 'error'],
    ['[agent:exec] x: run #3 killed (SIGKILL)', 'error'],
    ['[agent:exec] x: run #3 TIMED OUT after 60s (60000ms) — no result was returned.', 'error'],
    ['[agent:exec] x: spawn failed (ENOENT)', 'error'],
    ['[agent:exec] x: run failed (EACCES)', 'error'],
    ['[agent:exec] error: y', 'error'],
    ['[agent:exec] clodex-ctl-read: [ctl local exit 2] no such verb', 'ok'],
    ['[agent:exec] clodex-team: run #2 TOTALS 10 pass', 'ok'],
    ['{"status":"started","runId":1,"cmd":"x"}', 'ok'],
    ['[agent:exec] status: no run #7 on this seat.', 'ok'],
    ['[agent:exec] x: error: y', 'ok'],
    ['[agent:exec] x: ok (exit 0, no output)', 'ok'],
  ]) assert.strictEqual(classifyReplyLine('exec', line), want, line);
});

test('t1719 the dm brief tells a subagent where replies land', () => {
  assert.strictEqual(registry.DM_TOOL.brief, 'To message another Clodex seat use the `dm` MCP tool (to, body); replies arrive as notes after your next tool call, prefixed [dm <nonce> from <seat>].');
});

test('t1719 a dm refusal or rate limit is refused, an undelivered dm is an error, a delivery or park is ok', () => {
  const { classifyReplyLine } = registry;
  for (const [line, want] of [
    ['[agent:dm] refused: a subagent dm is never urgent', 'refused'],
    ['dm: rate limit — 10 in 60 s from a/alice', 'refused'],
    ['[agent:dm] NOT delivered to b: cold. Nothing was kept (b cannot park messages).', 'error'],
    ['[agent:dm] NOT delivered: no agent named "b". Check [agent:who] for reachable peers.', 'error'],
    ['[agent:dm] delivered to b/alice (a note after its next tool call)', 'ok'],
    ["[agent:dm] parked for b (cold) as p1 — it'll be delivered with b's next turn.", 'ok'],
    ['[agent:dm] error: x', 'error'],
  ]) assert.strictEqual(classifyReplyLine('dm', line), want, line);
});

test('C1b (a) parseTask done takes tN@origin; other subs keep the token whole', () => {
  const parseIntent = (line) => registry.parseWithRegistry(line, line);
  const pick = (line) => { const o = parseIntent(line); return o && { sub: o.sub, id: o.id, board: o.board, body: o.body, who: o.who }; };
  assert.deepStrictEqual(pick('[agent:task done t7@laptop] r'), { sub: 'done', id: 't7', board: 'laptop', body: 'r', who: null });
  assert.deepStrictEqual(pick('[agent:task done t7] r'), { sub: 'done', id: 't7', board: null, body: 'r', who: null });
  const add = parseIntent('[agent:task add t7@laptop] spec');
  assert.strictEqual(add.who, 't7@laptop');
  assert.strictEqual('board' in add, false);
});

test('team done: the mode is the positional, bare is null; done:report on create rides the create intent', () => {
  assert.deepStrictEqual(parseIntent('[agent:team done report]'), { type: 'team', sub: 'done', mode: 'report', body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team done]'), { type: 'team', sub: 'done', mode: null, body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team create shop root:/p done:report]'),
    { type: 'team-create', name: 'shop', root: '/p', lead: null, mode: null, kit: null, done: 'report', body: '' });
});

test('team create: share-root:yes sets shareRoot, any other value is a parse error naming the accepted value', () => {
  assert.deepStrictEqual(parseIntent('[agent:team create shop root:/p share-root:yes]'),
    { type: 'team-create', name: 'shop', root: '/p', lead: null, mode: null, kit: null, shareRoot: true, body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team create share-root:no shop root:/p]'),
    { type: 'team-create', name: 'shop', root: '/p', lead: null, mode: null, kit: null, shareRootError: 'share-root:no — the only accepted value is share-root:yes', body: '' });
  assert.strictEqual(parseIntent('[agent:team create shop root:/p share-root:]').shareRootError,
    'share-root: — the only accepted value is share-root:yes');
});
