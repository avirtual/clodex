'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const card = require('./operator-assistant-card.js');
const context = require('./operator-assistant-context.js');
const topics = require('./operator-assistant-topics.js');
const router = require('./operator-assistant-router.js');
const { createProc } = require('./operator-assistant-proc.js');
const { createLedger, localDay } = require('./operator-assistant-ledger.js');
const { createOplog } = require('./operator-assistant-oplog.js');

const MODEL = 'claude-sonnet-5-5';
const EFFORT = 'medium';
const BUDGET_FUSE_USD = 25;
const CORE_FILE = path.join(__dirname, 'resources', 'operator-assistant', 'core.md');
const SETTINGS = { statusLine: { type: 'command', command: 'true' } };
const BYTES_PER_TOKEN = 3;

const HELP = [
  'Type a question; it goes to the current topic.',
  '  @scope words        ask that scope and make it the current topic',
  '  @scope/topic words  ask only the records of one topic slug, as its own thread',
  '  @a @b words         ask each of up to three topics, one answer each; the current topic stays',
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
    clodentHome: path.join(home, 'clodent-home'),
    work: path.join(home, 'work'),
    settings: path.join(home, 'replay-settings.json'),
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

function createChat({
  home, recordsRoot, records, bin, childEnv, secret = null,
  maxBytes = context.SEED_MAX_BYTES, now = () => new Date(), print = () => {}, spawn, procOptions = {},
}) {
  const p = paths(home);
  for (const d of [home, p.clodentHome, p.work]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  fs.writeFileSync(p.settings, `${JSON.stringify(SETTINGS)}\n`, { mode: 0o600 });
  const ledger = createLedger({ dir: p.cost });
  const oplog = createOplog({ dir: p.log });
  const env = { ...childEnv, CLODENT_HOME: p.clodentHome };
  const redact = (s) => (secret ? String(s).split(secret).join('[key]') : String(s));
  const out = (text, opts) => print(redact(text), opts || {});
  const log = (entry) => oplog.append(JSON.parse(redact(JSON.stringify(entry))), now());

  let current = null;
  try { current = JSON.parse(fs.readFileSync(p.state, 'utf8')).current || null; } catch { }
  let proc = null;
  let procDay = null;
  let seq = 0;

  function saveState() {
    const tmp = `${p.state}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, current })}\n`, { mode: 0o600 });
    fs.renameSync(tmp, p.state);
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

  async function ensureProc(today) {
    if (proc && (procDay !== today || proc.state === 'down')) {
      await proc.stop();
      proc = null;
    }
    if (proc) return proc;
    const next = createProc({ bin, env, workDir: p.work, coreFile: CORE_FILE, settingsFile: p.settings, model: MODEL, effort: EFFORT, budgetUsd: BUDGET_FUSE_USD, spawn, ...procOptions });
    await next.start();
    proc = next;
    procDay = today;
    return proc;
  }

  async function turn(thread, text, siblings, fanned) {
    const at = now();
    const [scope, slug] = thread.split('/');
    const topic = topics.load(thread, { dir: p.topics });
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
    const topicMeta = { files: base.files, delivered, tier: base.tier };
    const tier = base.tier;
    const kept = `[operator] ${text}`;
    const ctx = context.turnContext(thread, { now: at, siblings, records: delta && delta.text });
    const id = `t-${at.toISOString()}-${crypto.randomBytes(3).toString('hex')}-${seq++}`;
    const day = localDay(at);
    ledger.dispatch({ id, now: at, topic: thread });
    let result;
    let sent = false;
    try {
      const pr = await ensureProc(day);
      await pr.setMessages(prepared.messages);
      sent = true;
      result = await pr.turn(kept, ctx);
    } catch (err) {
      const msg = redact(err && err.message ? err.message : err);
      if (!sent) ledger.settle({ id, now: now(), day, topic: thread, model: MODEL, result: null, error: msg.slice(0, 300) });
      log({ kind: 'error', topic: thread, text: msg });
      out(`${thread}: error: ${msg}`);
      if (proc && proc.state === 'down') proc = null;
      return;
    }
    ledger.settle({ id, now: now(), day, topic: thread, model: MODEL, result, error: result.isError ? redact(result.text).slice(0, 300) : null });
    const secs = (result.ms / 1000).toFixed(1);
    const meta = `${thread} · ${usd(result.costUsd)} · ${secs}s · ${tier}`;
    if (result.isError) {
      log({ kind: 'error', topic: thread, text: result.text, usd: result.costUsd, ms: result.ms });
      out(`${thread}: error: ${result.text}${result.budgetStop ? ' (the process budget is spent; it restarts with the next turn)' : ''}`);
      out(meta, { dim: true });
      if (result.budgetStop) { await proc.stop(); proc = null; }
      return;
    }
    const parsed = claimOf(result.text);
    if (parsed.claim !== 'not-mine') {
      topics.commit(topic, { prepared, kept, reply: result.text, usage: result.usage, now: now(), cardSha: base.cardSha, dir: p.topics, meta: topicMeta });
    }
    log({ kind: parsed.claim === 'not-mine' ? 'decline' : 'answer', topic: thread, text: parsed.shown, claim: parsed.claim, needs: parsed.needs, usd: result.costUsd, ms: result.ms, tier, rebuilt: prepared.rebuilt && prepared.rebuilt.reason, delivered: delta ? delta.ids : [] });
    if (fanned) out(`── ${thread} ──`);
    out(parsed.claim === 'not-mine' ? `${parsed.shown}\n(${thread} says this is not its topic${parsed.needs ? `; try @${parsed.needs}` : ''})` : parsed.shown);
    out(meta, { dim: true });
  }

  function command(name) {
    if (name === 'help') return out(HELP);
    if (name === 'topics') {
      const list = scopes();
      if (!list.length) return out(knownLine());
      const lines = [];
      for (const { scope, count } of list) {
        lines.push(`${scope === current ? '*' : ' '} ${scope} (${count})`);
        for (const [t, n] of slugsOf(scope)) lines.push(`${`${scope}/${t}` === current ? '*' : ' '}   ${t} (${n})`);
      }
      lines.push(current ? `Current topic: ${current}.` : 'No current topic.');
      return out(lines.join('\n'));
    }
    if (name === 'cost') {
      const at = now();
      const d = ledger.day(localDay(at));
      const all = ledger.total();
      const unsettled = (n) => (n ? `, ${n} unsettled` : '');
      return out(`Today ${usd(d.usd)} (${d.turns} turn${d.turns === 1 ? '' : 's'}${unsettled(d.unsettled)}). All time ${usd(all.usd)}${all.unsettled ? ` (${all.unsettled} unsettled)` : ''}. Spend is tracked, not limited.`);
    }
    if (name === 'card') {
      if (!current) return out(`No current topic. ${knownLine()}`);
      const [scope, slug] = current.split('/');
      return out(card.build(scope, { records, root: recordsRoot, now: now(), topic: slug || null }).text.trimEnd());
    }
    return out(`Unknown command /${name}. /help lists them.`);
  }

  async function handle(line) {
    const text = line.trim();
    if (!text) return {};
    const cmd = /^\/([a-z]+)$/.exec(text);
    if (cmd) {
      log({ kind: 'command', name: cmd[1] });
      if (cmd[1] === 'quit') return { quit: true };
      command(cmd[1]);
      return {};
    }
    const r = router.route(text, { current, resolve });
    log(r.refuse ? { kind: 'operator', text: line, refused: r.refuse } : { kind: 'operator', text: line, target: r.targets, signal: r.signal });
    if (r.refuse === 'no-topic') { out(`No current topic. ${knownLine()} Start with @<scope>.`); return {}; }
    if (r.refuse === 'unknown-topic') { out(`Unknown topic @${r.detail}. ${knownLine()} Nothing was sent.`); return {}; }
    if (r.refuse === 'too-many') { out(`Too many topics: ${r.detail}. Nothing was sent.`); return {}; }
    if (r.refuse) return {};
    const switchTo = () => {
      if (r.current === current) return;
      current = r.current;
      saveState();
    };
    if (!r.targets.length) {
      switchTo();
      out(`Current topic: ${current}.`);
      return {};
    }
    const fanned = r.targets.length > 1;
    for (const thread of r.targets) {
      await turn(thread, text, r.targets.filter((t) => t !== thread), fanned);
    }
    switchTo();
    return {};
  }

  async function close() {
    if (proc) await proc.stop();
    proc = null;
  }

  return { handle, close, get current() { return current; } };
}

module.exports = { createChat, claimOf, paths, HELP, MODEL, EFFORT, BUDGET_FUSE_USD, CORE_FILE };
