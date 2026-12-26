'use strict';

const nodeFs = require('fs');
const nodePath = require('path');
const nodeCrypto = require('crypto');

const { lineBreakOwed } = require('./fs-util');
const { createLedger, localDay } = require('./operator-assistant-ledger.js');

const ROUTER_NAME = 'router';
const ROUTER_MODEL = 'claude-haiku-5-5';
const ROUTER_FILE = nodePath.join(__dirname, 'resources', 'operator-assistant', 'router.md');
const ROUTER_ROUTE = 'assistant-router';
const ROUTER_CONTEXT = 'Pick the member for the message in this turn. Reply with the JSON object only.';
const ROUTER_TIMEOUT_MS = 4000;
const ROUTER_TURN_TIMEOUT_MS = 30000;
const SENTENCE_MAX = 300;
const RECENCY_MS = 10 * 60 * 1000;
const READDRESS_MS = 2 * 60 * 1000;
const RECENT_MAX = 3;
const TOPICS_MAX = 12;
const ROUTES_FILE = 'routes.jsonl';
const GENERALIST = 'front';
const HOW = Object.freeze(['address', 'router', 'source', 'check', 'named', 'recency', 'fallback']);
const CONFIDENCE = Object.freeze(['high', 'low']);
const LABEL_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const PEER_TEAM_RE = /^(?!\.+ )[a-zA-Z0-9._-]{1,64} on (?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const MEMBER_RE = /^(?!\.+(?:\/|$))[a-zA-Z0-9._-]{1,64}(?:\/[a-z0-9][a-z0-9-]{0,63})?$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STAMP_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z)?$/;

const safe = (re, v) => (typeof v === 'string' && re.test(v) ? v : null);
const scopeOf = (id) => id.split('/')[0];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function dateOf(v) {
  let s = v;
  if (v instanceof Date) s = Number.isNaN(v.getTime()) ? '' : v.toISOString();
  else if (typeof v === 'number' && Number.isFinite(v)) s = new Date(v).toISOString();
  if (typeof s !== 'string' || !STAMP_RE.test(s.replace(/\.\d+Z$/, 'Z'))) return null;
  return s.slice(0, 10);
}

function aboutOf(row, count) {
  const parts = [`Project ${row.project || scopeOf(row.id)}`];
  if (row.team) parts.push(`${row.team.length === 1 ? 'team' : 'teams'} ${row.team.join(', ')}`);
  if (Number.isSafeInteger(count) && count >= 0) parts.push(`${count} ${count === 1 ? 'record' : 'records'}`);
  if (row.newest) parts.push(`newest record ${row.newest}`);
  return `${parts.join(', ')}.`;
}

function directory(rows) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = r && safe(MEMBER_RE, r.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const row = { id, kind: id === GENERALIST ? 'generalist' : 'project' };
    const project = safe(LABEL_RE, r.project);
    if (project && row.kind === 'project') row.project = project;
    const team = (Array.isArray(r.team) ? r.team : [r.team]).filter((t) => safe(LABEL_RE, t) || safe(PEER_TEAM_RE, t));
    if (team.length && row.kind === 'project') row.team = [...new Set(team)];
    const topics = (Array.isArray(r.topics) ? r.topics : []).filter((t) => safe(SLUG_RE, t)).slice(0, TOPICS_MAX);
    if (topics.length) row.topics = topics;
    const newest = dateOf(r.newest);
    if (newest) row.newest = newest;
    if (row.kind === 'project') row.about = aboutOf(row, r.records);
    out.push(row);
  }
  if (!seen.has(GENERALIST)) out.unshift({ id: GENERALIST, kind: 'generalist' });
  return out;
}

function routerInput({ members, recent = [], pending = [], waiting = [], message, now }) {
  const ids = new Set(members.map((m) => m.id));
  const known = (id) => typeof id === 'string' && ids.has(id);
  return JSON.stringify({
    members,
    recent: recent.filter((x) => x && typeof x.sentence === 'string' && safe(MEMBER_RE, x.member) && Number.isFinite(x.at)).slice(-RECENT_MAX)
      .map((x) => ({ sentence: x.sentence.slice(0, SENTENCE_MAX), member: x.member, ageMinutes: Math.max(0, Math.floor((now - x.at) / 60000)) })),
    pending: pending.filter((x) => x && known(x.member) && safe(LABEL_RE, x.id)).map((x) => ({ member: x.member, id: x.id })),
    waiting: waiting.filter((x) => x && known(x.member) && Number.isSafeInteger(x.count) && x.count > 0).map((x) => ({ member: x.member, count: x.count })),
    message: String(message),
  });
}

function parseVerdict(text, members) {
  let o;
  try { o = JSON.parse(String(text).trim()); } catch { return { state: 'invalid', why: 'not json' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { state: 'invalid', why: 'not an object' };
  if (Object.keys(o).sort().join(',') !== 'confidence,member') return { state: 'invalid', why: 'keys' };
  if (!CONFIDENCE.includes(o.confidence)) return { state: 'invalid', why: 'confidence' };
  if (typeof o.member !== 'string' || !members.some((m) => m.id === o.member)) return { state: 'invalid', why: 'unknown member' };
  return { state: 'ok', member: o.member, confidence: o.confidence };
}

const namesIn = (text, label) => new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(label)}(?![A-Za-z0-9_-])`, 'i').test(text);
const sourceNamed = (text, label) => new RegExp(`(?<![A-Za-z0-9_'\u2019-])${escapeRe(label)}(?![A-Za-z0-9_'\u2019-])`, 'i').test(text);
const peerParts = (team) => (PEER_TEAM_RE.test(team) ? team.split(' on ') : []);
const SOURCE_MIN = 3;

function namedProjects(sentence, members, min = 1) {
  const text = String(sentence || '');
  const hits = new Set();
  for (const m of members) {
    if (m.kind !== 'project') continue;
    for (const label of new Set([scopeOf(m.id), m.project, ...(m.team || [])].filter(Boolean))) {
      if (label.length >= min && namesIn(text, label)) hits.add(scopeOf(m.id));
    }
  }
  return hits;
}

function namedWithTeam(sentence, members) {
  const hits = [...namedProjects(sentence, members, SOURCE_MIN)];
  return hits.length === 1 && members.some((m) => scopeOf(m.id) === hits[0] && m.team) ? hits[0] : null;
}

function heldPeerSource(sentence, members) {
  const text = String(sentence || '');
  const holders = new Map();
  for (const m of members) {
    if (m.kind !== 'project') continue;
    for (const label of new Set((m.team || []).flatMap(peerParts))) {
      if (label.length < SOURCE_MIN) continue;
      const key = label.toLowerCase();
      if (!holders.has(key)) holders.set(key, new Set());
      holders.get(key).add(m.id);
    }
  }
  const held = new Set();
  for (const [label, ids] of holders) {
    if (!sourceNamed(text, label)) continue;
    if (ids.size !== 1) return null;
    held.add([...ids][0]);
  }
  return held.size === 1 ? [...held][0] : null;
}

function byRouter({ verdict, named, direct, last, now }) {
  const front = (how, confidence = null) => ({ member: GENERALIST, how, confidence });
  if (verdict.state === 'ok') {
    if (named.size > 1 || (named.size === 1 && !named.has(scopeOf(verdict.member)))) return front('check', verdict.confidence);
    if (verdict.confidence === 'high') return { member: verdict.member, how: 'router', confidence: 'high' };
    if (verdict.member !== GENERALIST) return { member: verdict.member, how: 'router', confidence: 'low', lowTaken: true };
    return front('fallback', verdict.confidence);
  }
  if (direct) return { member: direct, how: 'named', confidence: null };
  if (verdict.state === 'invalid') return front('fallback');
  if (!named.size && last && safe(MEMBER_RE, last.member) && now - last.at <= RECENCY_MS) return { member: last.member, how: 'recency', confidence: null };
  return front('fallback');
}

function decide({ verdict, named, direct = null, held = null, last, now }) {
  const confident = verdict.state === 'ok' && verdict.confidence === 'high' && verdict.member !== GENERALIST;
  if (held && !(confident && scopeOf(verdict.member) !== scopeOf(held))) return { member: held, how: 'source', confidence: verdict.state === 'ok' ? verdict.confidence : null };
  const d = byRouter({ verdict, named, direct, last, now });
  return held ? { ...d, sourceSkipped: held } : d;
}

function processAsk(getHandle) {
  return async (input) => {
    const h = getHandle();
    if (!h) throw new Error('no router process');
    await h.setMessages([]);
    return h.turn(input, ROUTER_CONTEXT, { timeoutMs: ROUTER_TURN_TIMEOUT_MS });
  };
}

function routerHandle(supervisor, { home, model = ROUTER_MODEL, path = nodePath }) {
  return supervisor.member(ROUTER_NAME, {
    coreFile: ROUTER_FILE, workDir: path.join(home, ROUTER_NAME, 'work'), route: ROUTER_ROUTE, idleMs: 0, model,
  });
}

function startRouter(supervisor, opts, log = null) {
  const warn = (e) => { if (log) log.warn('assistant-routing', `router not started: ${(e && e.message) || e}`); return false; };
  try {
    return Promise.resolve(routerHandle(supervisor, opts).ensure()).then(() => true, warn);
  } catch (e) {
    return Promise.resolve(warn(e));
  }
}

function createRouting({
  home, ask = null, model = ROUTER_MODEL, now = () => Date.now(), timeoutMs = ROUTER_TIMEOUT_MS,
  setTimer = setTimeout, clearTimer = clearTimeout, fs = nodeFs, path = nodePath, crypto = nodeCrypto, log = null,
}) {
  const ledger = createLedger({ dir: path.join(home, 'cost') });
  const dir = path.join(home, 'log');
  const file = path.join(dir, ROUTES_FILE);
  const clock = () => { const t = now(); return typeof t === 'number' ? t : t.getTime(); };
  let calls = Promise.resolve();
  let order = Promise.resolve();
  let lastRouted = null;
  let seq = 0;

  function append(line) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.appendFileSync(file, `${lineBreakOwed(file, fs)}${JSON.stringify(line)}\n`, { mode: 0o600 });
    } catch (e) {
      if (log) log.warn('assistant-routing', `route line not written: ${(e && e.message) || e}`);
    }
  }

  function call(input) {
    const t0 = clock();
    const id = `r-${new Date(t0).toISOString()}-${crypto.randomBytes(3).toString('hex')}-${seq++}`;
    const day = localDay(t0);
    const settle = (result, error) => {
      try {
        ledger.settle({ id, now: clock(), day, topic: ROUTER_NAME, model, result, error, tag: { role: ROUTER_NAME, kind: ROUTER_NAME } });
      } catch (e) {
        if (log) log.warn('assistant-routing', `router cost not settled: ${(e && e.message) || e}`);
      }
    };
    try { ledger.dispatch({ id, now: t0, topic: ROUTER_NAME }); } catch (e) { if (log) log.warn('assistant-routing', `router cost not reserved: ${(e && e.message) || e}`); }
    return Promise.resolve().then(() => ask(input)).then((result) => {
      settle(result || null, result && !result.isError ? null : 'router error');
      return result;
    }, (err) => {
      settle(null, 'router failed');
      throw err;
    });
  }

  function submit({ sentence, members, recent = [], last = null, pending = [], waiting = [] }) {
    const at = clock();
    const snap = { members: directory(members), recent: recent.map((x) => ({ ...x })), last: last ? { ...last } : null, pending: pending.map((x) => ({ ...x })), waiting: waiting.map((x) => ({ ...x })) };
    const named = namedProjects(sentence, snap.members);
    const direct = namedWithTeam(sentence, snap.members);
    const held = heldPeerSource(sentence, snap.members);
    const input = routerInput({ members: snap.members, recent: snap.recent, pending: snap.pending, waiting: snap.waiting, message: sentence, now: at });
    const decided = new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (verdict, usd) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimer(timer);
        const d = decide({ verdict, named, direct, held, last: snap.last, now: at });
        resolve({ ...d, routerMs: verdict.why === 'absent' ? null : clock() - at, routerUsd: usd === undefined ? null : usd, verdict: verdict.state, input });
      };
      if (!ask) { finish({ state: 'failed', why: 'absent' }); return; }
      timer = setTimer(() => finish({ state: 'failed', why: 'timeout' }), timeoutMs);
      const run = calls.then(() => (settled ? null : call(input)));
      calls = run.then(() => {}, () => {});
      run.then((result) => {
        if (result === null) return;
        if (!result || result.isError) { finish({ state: 'failed', why: 'error' }, result ? result.costUsd : undefined); return; }
        finish(parseVerdict(result.text, snap.members), result.costUsd);
      }, () => finish({ state: 'failed', why: 'error' }));
    });
    const out = order.then(() => decided);
    order = out.then(() => {}, () => {});
    return out;
  }

  function record(turn, decision) {
    const at = clock();
    const targets = Array.isArray(decision.members) ? decision.members : [decision.member];
    const line = {
      turn, at: new Date(at).toISOString(), member: targets[0], how: decision.how,
      confidence: decision.confidence == null ? null : decision.confidence,
      routerMs: decision.routerMs == null ? null : decision.routerMs, routerUsd: decision.routerUsd == null ? null : decision.routerUsd,
    };
    if (targets.length > 1) line.members = targets;
    if (decision.sourceSkipped) line.sourceSkipped = decision.sourceSkipped;
    if (decision.lowTaken) line.lowTaken = true;
    append(line);
    if (decision.how === 'address') {
      if (lastRouted && !targets.includes(lastRouted.member) && at - lastRouted.at <= READDRESS_MS) {
        append({ turn: lastRouted.turn, at: line.at, readdressedWithin2m: true });
        lastRouted = null;
      }
      return line;
    }
    lastRouted = { turn, at, member: line.member };
    return line;
  }

  function handedOver(turn) {
    append({ turn, at: new Date(clock()).toISOString(), handedOver: true });
  }

  function routes() {
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
    const byTurn = new Map();
    for (const l of raw.split('\n')) {
      if (!l.trim()) continue;
      let o;
      try { o = JSON.parse(l); } catch { continue; }
      if (!o || typeof o.turn !== 'string') continue;
      if (o.how) byTurn.set(o.turn, { ...(byTurn.get(o.turn) || {}), ...o });
      else if (byTurn.has(o.turn)) {
        const { at: _at, turn: _turn, ...fields } = o;
        Object.assign(byTurn.get(o.turn), fields);
      }
    }
    return [...byTurn.values()];
  }

  return { submit, record, handedOver, routes, file };
}

module.exports = {
  createRouting, routerHandle, startRouter, processAsk, directory, routerInput, parseVerdict, namedProjects, heldPeerSource, decide,
  ROUTER_NAME, ROUTER_MODEL, ROUTER_FILE, ROUTER_ROUTE, ROUTER_CONTEXT, ROUTER_TIMEOUT_MS, ROUTER_TURN_TIMEOUT_MS, SENTENCE_MAX, RECENCY_MS, READDRESS_MS, ROUTES_FILE, HOW, GENERALIST,
};
