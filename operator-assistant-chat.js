'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const card = require('./operator-assistant-card.js');
const context = require('./operator-assistant-context.js');
const topics = require('./operator-assistant-topics.js');
const router = require('./operator-assistant-router.js');
const { createLedger, localDay } = require('./operator-assistant-ledger.js');
const { createOplog } = require('./operator-assistant-oplog.js');
const CATALOG = require('./resources/operator-assistant/tools.json');

const MODEL = 'claude-sonnet-5-5';
const EFFORT = 'medium';
const CORE_FILE = path.join(__dirname, 'resources', 'operator-assistant', 'core.md');
const BYTES_PER_TOKEN = 3;
const FRONT = router.FRONT;
const ALL_TEAMS = '*';
const READ_VERBS = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records'];
const JOB_PROC = { operator: 'desk', challenge: 'desk', consult: 'worker', watch: 'worker' };
const TAIL_MAX = 3;
const TAIL_AGE_MS = 30 * 60 * 1000;
const TAIL_ANSWER_BYTES = 600;
const TAIL_BYTES = 3072;
const TAIL_SCAN = 200;
const TAIL_HEAD = '=== Earlier in this conversation, in other threads. Not your records. Use it only to resolve what the operator refers to.';
const CHALLENGE = 'The operator asks to be argued with. Do not summarise and do not agree. From the records: name each ruling or decision this would reverse, with its id; each commitment it would break; each unknown it assumes settled. End with the one question he has not answered. If the records give no ground for objection, say so in one sentence.';
const FRONT_CARD = { text: 'front has no card and no records: it answers what is not about one project.\n', sha: 'front' };

const HELP = [
  'Type a question; it goes to the current topic.',
  '  @scope words        ask that scope and make it the current topic',
  '  @scope/topic words  ask only the records of one topic slug, as its own thread',
  '  @a @b words         ask each of up to three topics, one answer each; the current topic stays',
  '  @front words        ask the front thread, which is about no one project',
  '  /challenge words    have the current or addressed topic argue against you, from the seed alone',
  '  /topics             scopes and their topic slugs, with record counts',
  '  /cost               today\'s spend, the all-time total and any unsettled turns',
  '  /card               the current topic\'s card',
  '  /help               this text',
  '  /quit               leave',
  'Spend is tracked, not limited.',
].join('\n');

function paths(home) {
  return {
    home,
    log: path.join(home, 'log'),
    cost: path.join(home, 'cost'),
    topics: path.join(home, 'topics'),
    state: path.join(home, 'state.json'),
  };
}

const usd = (x) => `${x.toFixed(4)} USD`;

function claimOf(text) {
  const lines = text.trimEnd().split('\n');
  const last = lines[lines.length - 1] || '';
  if (!/^claims:/.test(last)) return { shown: text.trim(), claim: 'none' };
  const shown = lines.slice(0, -1).join('\n').trim();
  if (/not mine/.test(last)) return { shown, claim: 'not-mine', needs: (/needs\s+(\S+)/.exec(last) || [])[1] || null };
  if (/no action/.test(last)) return { shown, claim: 'no-action' };
  return { shown, claim: 'answered' };
}

function cutBytes(text, cap) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= cap) return text;
  let end = cap;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8');
}

function renderEntry(e) {
  const meta = () => ({ text: `${e.thread} · ${usd(e.usd)} · ${(e.ms / 1000).toFixed(1)}s · ${e.tier}`, dim: true });
  if (e.kind === 'command' || e.kind === 'refused' || e.kind === 'note') return e.text ? [{ text: e.text }] : [];
  if (e.kind === 'answer' || e.kind === 'decline') {
    const head = e.fanned ? [{ text: `── ${e.thread} ──` }] : [];
    const text = e.kind === 'decline' ? `${e.text}\n(${e.thread} says this is not its topic${e.needs ? `; try @${e.needs}` : ''})` : e.text;
    return [...head, { text }, meta()];
  }
  if (e.kind === 'error') {
    const line = { text: `${e.thread}: error: ${e.text}${e.budgetStop ? ' (the process budget is spent; it restarts with the next turn)' : ''}` };
    return typeof e.usd === 'number' ? [line, meta()] : [line];
  }
  if (e.kind === 'aborted') return [{ text: `${e.thread}: aborted` }];
  return [];
}

function createConversation({
  home, recordsRoot, records, supervisor, secret = null, catalog = CATALOG,
  maxBytes = context.SEED_MAX_BYTES, now = () => new Date(), onEntry = () => {}, feed = null, estimate = null, surface = 'terminal',
}) {
  const p = paths(home);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const ledger = createLedger({ dir: p.cost });
  const oplog = createOplog({ dir: p.log });
  const redact = (s) => (secret ? String(s).split(secret).join('[key]') : String(s));
  const scrub = (v) => JSON.parse(redact(JSON.stringify(v)));
  const emit = (entry) => {
    const line = oplog.append(JSON.parse(redact(JSON.stringify(entry))), now());
    onEntry(line);
    return line;
  };
  const verbs = catalog.map((r) => r.name);

  let current = null;
  try { current = JSON.parse(fs.readFileSync(p.state, 'utf8')).current || null; } catch { }
  let seq = 0;
  let generation = 0;
  const jobs = new Map();
  const tokens = new Map();

  function saveState() {
    const tmp = `${p.state}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, current })}\n`, { mode: 0o600 });
    fs.renameSync(tmp, p.state);
  }

  function commitCurrent(next) {
    if (!next || next === current) return;
    current = next;
    saveState();
  }

  function scopes() {
    let names = [];
    try { names = fs.readdirSync(recordsRoot).sort(); } catch { return []; }
    const outList = [];
    for (const name of names) {
      let files = [];
      try { files = fs.readdirSync(path.join(recordsRoot, name, 'records')).filter((f) => f.endsWith('.md')); } catch { continue; }
      if (files.length) outList.push({ scope: name, count: files.length });
    }
    return outList;
  }

  function slugsOf(scope) {
    const loaded = card.readScope(records, recordsRoot, scope);
    const counts = new Map();
    for (const e of loaded ? loaded.records : []) for (const t of e.record.topics) counts.set(t, (counts.get(t) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  }

  function resolve(token) {
    const [s, slug, ...rest] = token.split('/');
    if (rest.length) return null;
    const hit = scopes().find((x) => x.scope.toLowerCase() === s.toLowerCase());
    if (!hit) return null;
    if (slug === undefined) return hit.scope;
    const found = slugsOf(hit.scope).find(([t]) => t === slug.toLowerCase());
    return found ? `${hit.scope}/${found[0]}` : null;
  }

  function knownLine() {
    const list = scopes();
    return list.length ? `Scopes with records: ${list.map((x) => `${x.scope} (${x.count})`).join(', ')}.` : `No scope has records under ${recordsRoot}.`;
  }

  function procToken(name) {
    return Object.freeze({ name, generation: tokens.get(name) || 0 });
  }

  function newJob(kind, thread) {
    if (!JOB_PROC[kind]) throw new Error(`unknown job kind: ${kind}`);
    const team = thread === FRONT ? ALL_TEAMS : thread.split('/')[0];
    const allowed = kind === 'operator' ? verbs : verbs.filter((v) => READ_VERBS.includes(v));
    return {
      kind,
      role: kind === 'operator' ? (thread === FRONT ? 'front' : 'project') : kind,
      team,
      thread: kind === 'operator' || kind === 'challenge' ? thread : null,
      seedOf: thread,
      proc: JOB_PROC[kind],
      mandate: Object.freeze({ node: '', team, verbs: Object.freeze([...allowed]) }),
      generation: null,
      state: 'new',
      calls: [],
    };
  }

  function jobOf(proc) {
    const name = proc && typeof proc === 'object' ? proc.name : proc;
    return jobs.get(name) || null;
  }

  function threadState(thread, at) {
    const topic = topics.load(thread, { dir: p.topics });
    if (thread === FRONT) {
      const prepared = topics.prepare(topic, { now: at, card: FRONT_CARD, reseed: true });
      return { topic, prepared: scrub(prepared), seedCard: FRONT_CARD, base: { delivered: {}, files: {}, tier: 'none', cardSha: FRONT_CARD.sha }, delta: null, topicMeta: undefined, tier: 'none' };
    }
    const [scope, slug] = thread.split('/');
    const files = context.recordFiles(recordsRoot, scope);
    const built = card.build(scope, { records, root: recordsRoot, now: at, topic: slug || null });
    const seed = context.seedRecords(scope, { records, root: recordsRoot, topic: slug || null, maxBytes });
    const seedCard = { text: `${built.text}\n${seed.sentence}\n${seed.text}`, sha: topic.meta ? topic.cardSha : seed.key };
    const cutAtTokens = topics.CUT_AT_TOKENS + Math.ceil(Buffer.byteLength(seedCard.text) / BYTES_PER_TOKEN);
    let prepared = topics.prepare(topic, { now: at, card: seedCard, reseed: true, cutAtTokens });
    if (prepared.notice) prepared = topics.withNotice(prepared, prepared.notice.trimEnd());
    const base = prepared.rebuilt || !topic.meta ? { files, delivered: {}, tier: seed.tier, cardSha: seed.key } : { delivered: {}, ...topic.meta, cardSha: topic.cardSha };
    const changed = Object.keys(files).filter((n) => files[n] !== base.files[n] && base.delivered[n] !== files[n]);
    const delta = changed.length
      ? context.recordsText(scope, { records, root: recordsRoot, topic: slug || null, ids: changed.map((n) => n.slice(0, -3)) })
      : null;
    const delivered = { ...base.delivered };
    for (const n of changed) delivered[n] = files[n];
    return { topic, prepared: scrub(prepared), seedCard, base, delta, topicMeta: { files: base.files, delivered, tier: base.tier }, baseMeta: { files: base.files, delivered: base.delivered, tier: base.tier }, tier: base.tier };
  }

  function tailFor(thread, at, replyTo) {
    const entries = oplog.log({ limit: TAIL_SCAN });
    const ops = new Map(entries.filter((e) => e.kind === 'operator').map((e) => [e.id, e]));
    const picked = [];
    for (let i = entries.length - 1; i >= 0 && picked.length < TAIL_MAX; i--) {
      const e = entries[i];
      if (e.kind !== 'answer' || !e.thread || e.thread === thread || (replyTo && e.replyTo === replyTo)) continue;
      if (at.getTime() - Date.parse(e.at) > TAIL_AGE_MS) break;
      const op = ops.get(e.replyTo);
      if (op) picked.unshift({ op, answer: e });
    }
    const blocks = picked.map(({ op, answer }) => ({
      id: answer.id,
      text: `[operator, to ${answer.thread}, ${op.at.slice(11, 16)}Z] ${op.text}\n[${answer.thread} answered] ${cutBytes(answer.text, TAIL_ANSWER_BYTES)}\n`,
    }));
    while (blocks.length && Buffer.byteLength(blocks.map((b) => b.text).join('')) > TAIL_BYTES) blocks.shift();
    if (!blocks.length) return { ids: [], text: null };
    return { ids: blocks.map((b) => b.id), text: redact(`${TAIL_HEAD}\n${blocks.map((b) => b.text).join('')}`) };
  }

  function contextFor(job, at, { siblings = [], delta = null, parts = [] }) {
    const role = `Role this turn: ${job.role}, for ${job.team === ALL_TEAMS ? 'all teams' : job.team}.\n`;
    const base = context.turnContext(job.seedOf, { now: at, siblings, records: delta && delta.text });
    const extra = parts.filter(Boolean);
    if (!extra.length) return `${role}${base}`;
    return `${role}${base.endsWith('\n\n') ? base : `${base}\n`}${extra.join('\n')}`;
  }

  async function runJob(job, text, contextParts = [], opts = {}) {
    const holder = jobs.get(job.proc);
    if (holder && holder.state === 'running') {
      return { thread: job.thread || job.seedOf, outcome: 'busy', text: `${job.proc} is busy with a ${holder.kind} job. Nothing was sent.`, usd: null, ms: null, tools: [] };
    }
    generation += 1;
    job.generation = generation;
    job.token = Object.freeze({ name: job.proc, generation });
    job.state = 'running';
    jobs.set(job.proc, job);
    tokens.set(job.proc, generation);
    try {
      return await runningJob(job, text, contextParts, opts);
    } finally {
      if (job.state === 'running') job.state = 'ended';
    }
  }

  async function runningJob(job, text, contextParts, { siblings = [], replyTo = null }) {
    const at = now();
    const finish = (state) => {
      job.state = state;
      return [...job.calls];
    };
    const st = threadState(job.seedOf, at);
    const messages = job.kind === 'operator' ? st.prepared.messages : topics.seed(job.seedOf, st.seedCard.text);
    const delta = job.kind === 'operator' ? st.delta : null;
    const ctx = redact(contextFor(job, at, { siblings, delta, parts: contextParts }));
    const kept = redact(`[operator] ${text}`);
    const id = `t-${at.toISOString()}-${crypto.randomBytes(3).toString('hex')}-${seq++}`;
    const day = localDay(at);
    const topicName = job.thread || job.seedOf;
    const handle = supervisor && supervisor.procs && supervisor.procs[job.proc];
    const outcome = { thread: topicName, tier: st.tier, rebuilt: job.kind === 'operator' && st.prepared.rebuilt ? st.prepared.rebuilt.reason : null, delivered: delta ? delta.ids : [], context: ctx };
    ledger.dispatch({ id, now: at, topic: topicName });
    let result;
    let sent = false;
    try {
      if (!handle) throw Object.assign(new Error(`no ${job.proc} process`), { code: 'spawn' });
      await handle.setMessages(messages);
      sent = true;
      result = await handle.turn(kept, ctx);
    } catch (err) {
      const msg = redact(err && err.message ? err.message : err);
      const aborted = err && err.code === 'aborted';
      if (!sent) ledger.settle({ id, now: now(), day, topic: topicName, model: MODEL, result: null, error: msg.slice(0, 300) });
      const tools = finish(aborted ? 'aborted' : 'ended');
      return { ...outcome, outcome: aborted ? 'aborted' : 'error', text: msg, usd: null, ms: null, tools };
    }
    const tools = finish('ended');
    ledger.settle({
      id, now: now(), day, topic: topicName, model: MODEL, result, error: result.isError ? redact(result.text).slice(0, 300) : null,
      tag: { role: job.role, kind: job.kind, tools, requests: result.numRequests },
    });
    const done = { ...outcome, usd: result.costUsd, ms: result.ms, tools };
    const reply = typeof result.text === 'string' ? redact(result.text) : result.text;
    if (result.isError) return { ...done, outcome: 'error', text: reply, budgetStop: !!result.budgetStop };
    const parsed = claimOf(reply);
    if (parsed.claim !== 'not-mine' && (job.kind === 'operator' || job.kind === 'challenge')) {
      const target = job.kind === 'operator' ? st : threadState(job.thread, now());
      topics.commit(target.topic, { prepared: target.prepared, kept, reply, usage: result.usage, now: now(), cardSha: target.base.cardSha, dir: p.topics, meta: job.kind === 'operator' ? target.topicMeta : target.baseMeta });
    }
    return { ...done, outcome: parsed.claim === 'not-mine' ? 'decline' : 'answer', text: parsed.shown, raw: reply, claim: parsed.claim, needs: parsed.needs };
  }

  async function turn(kind, thread, text, { siblings = [], fanned = false, replyTo, parts = [] }) {
    const job = newJob(kind, thread);
    const at = now();
    const tail = tailFor(thread, at, replyTo);
    const fed = feed ? feed(thread, at) : null;
    const est = estimate ? estimate(thread, at) : null;
    const extra = [fed, tail.text, ...parts];
    const r = await runJob(job, text, extra, { siblings, replyTo });
    const common = { thread, replyTo, job: kind, role: job.role, ...(fanned ? { fanned: true } : {}) };
    const spend = { usd: r.usd, ms: r.ms, tier: r.tier };
    if (r.outcome === 'aborted') emit({ kind: 'aborted', ...common, text: r.text, tools: r.tools });
    else if (r.outcome === 'error' || r.outcome === 'busy') {
      emit({ kind: 'error', ...common, text: r.text, ...(r.usd === null ? {} : spend), ...(r.budgetStop ? { budgetStop: true } : {}), tools: r.tools });
    } else {
      emit({
        kind: r.outcome, ...common, text: r.text, claim: r.claim, ...(r.outcome === 'decline' ? { needs: r.needs } : {}),
        ...spend, rebuilt: r.rebuilt, delivered: r.delivered, tail: tail.ids, tools: r.tools, ...(est ? { estimate: est } : {}),
      });
    }
    return r.outcome;
  }

  function command(name) {
    if (name === 'help') return HELP;
    if (name === 'topics') {
      const list = scopes();
      if (!list.length) return knownLine();
      const lines = [];
      for (const { scope, count } of list) {
        lines.push(`${scope === current ? '*' : ' '} ${scope} (${count})`);
        for (const [t, n] of slugsOf(scope)) lines.push(`${`${scope}/${t}` === current ? '*' : ' '}   ${t} (${n})`);
      }
      lines.push(current ? `Current topic: ${current}.` : 'No current topic.');
      return lines.join('\n');
    }
    if (name === 'cost') {
      const d = ledger.day(localDay(now()));
      const all = ledger.total();
      const unsettled = (n) => (n ? `, ${n} unsettled` : '');
      return `Today ${usd(d.usd)} (${d.turns} turn${d.turns === 1 ? '' : 's'}${unsettled(d.unsettled)}). All time ${usd(all.usd)}${all.unsettled ? ` (${all.unsettled} unsettled)` : ''}. Spend is tracked, not limited.`;
    }
    if (name === 'card') {
      if (!current) return `No current topic. ${knownLine()}`;
      if (current === FRONT) return 'front has no card.';
      const [scope, slug] = current.split('/');
      return card.build(scope, { records, root: recordsRoot, now: now(), topic: slug || null }).text.trimEnd();
    }
    return `Unknown command /${name}. /help lists them.`;
  }

  function refusal(r) {
    if (r.refuse === 'no-thread') return `No current topic. ${knownLine()} Start with @<scope>.`;
    if (r.refuse === 'unknown-thread') return `Unknown topic @${r.detail}. ${knownLine()} Nothing was sent.`;
    if (r.refuse === 'too-many') return `Too many topics: ${r.detail}. Nothing was sent.`;
    return null;
  }

  async function handle(line) {
    const text = line.trim();
    if (!text) return {};
    const challenge = /^\/challenge(?:\s+([\s\S]*))?$/.exec(text);
    const cmd = challenge ? null : /^\/([a-z]+)$/.exec(text);
    if (challenge && !(challenge[1] || '').trim()) {
      const bare = emit({ kind: 'operator', surface, text });
      emit({ kind: 'refused', replyTo: bare.id, code: 'no-thread', text: '/challenge needs words. Nothing was sent.' });
      return {};
    }
    if (cmd) {
      if (cmd[1] === 'quit') {
        emit({ kind: 'command', name: 'quit' });
        return { quit: true };
      }
      emit({ kind: 'command', name: cmd[1], text: command(cmd[1]) });
      return {};
    }
    const r = router.route(challenge ? (challenge[1] || '') : text, { current, resolve });
    const op = emit(r.refuse ? { kind: 'operator', surface, text } : { kind: 'operator', surface, text, target: r.targets, signal: r.signal });
    const refuse = (code, said) => { emit({ kind: 'refused', replyTo: op.id, code, text: said }); return {}; };
    if (r.refuse) {
      const said = refusal(r);
      return said ? refuse(r.refuse, said) : {};
    }
    if (!r.targets.length) {
      if (challenge) return refuse('no-thread', '/challenge needs words. Nothing was sent.');
      commitCurrent(r.candidate);
      emit({ kind: 'note', replyTo: op.id, text: `Current topic: ${current}.`, current });
      return {};
    }
    if (challenge) {
      if (r.targets.length > 1) return refuse('too-many', 'A challenge goes to one topic. Nothing was sent.');
      if (r.targets[0] === FRONT) return refuse('no-thread', '/challenge needs a project topic; front has no records. Nothing was sent.');
      const outcome = await turn('challenge', r.targets[0], text, { replyTo: op.id, parts: [`${CHALLENGE}\n`] });
      if (outcome === 'answer') commitCurrent(r.candidate);
      return {};
    }
    const fanned = r.targets.length > 1;
    let outcome = null;
    for (const thread of r.targets) {
      outcome = await turn('operator', thread, text, { siblings: r.targets.filter((t) => t !== thread), fanned, replyTo: op.id });
    }
    if (!fanned && outcome === 'answer') commitCurrent(r.candidate);
    return {};
  }

  async function abort() {
    for (const [name, job] of jobs) {
      if (job.state !== 'running') continue;
      const h = supervisor && supervisor.procs && supervisor.procs[name];
      if (h) await h.abort();
    }
  }

  async function close() {
    await abort();
  }

  return {
    handle, close, abort, runJob, newJob, jobOf, proc: procToken, log: (o) => oplog.log(o), patch: (id, fields) => oplog.patch(id, fields, now()),
    get current() { return current; },
  };
}

module.exports = { createConversation, renderEntry, claimOf, paths, HELP, MODEL, EFFORT, CORE_FILE, CHALLENGE, TAIL_HEAD, READ_VERBS, FRONT };
