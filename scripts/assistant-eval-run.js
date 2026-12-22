#!/usr/bin/env node
'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const records = require('./clodex-records.js');
const { watchSignals, drain } = require('./assistant-chat.js');
const { MODEL, FRONT } = require('../operator-assistant-chat.js');
const { createService } = require('../operator-assistant-service.js');
const { createLocalPorts, NO_SOURCE } = require('../operator-assistant-ports.js');
const { createPlanBackend, CONFIG_HOME } = require('../operator-assistant-backend-plan.js');
const { createApiBackend } = require('../operator-assistant-backend-api.js');
const { keyNames } = require('../operator-assistant-proc-claude.js');
const { parseArgs } = require('../operator-assistant-launch.js');
const { LIVE_READS, PORT_NAME } = require('../operator-assistant-tools.js');
const { createLedger, basisOf } = require('../operator-assistant-ledger.js');
const { createOplog } = require('../operator-assistant-oplog.js');
const { callName } = require('../operator-assistant-channel.js');
const { minuteText } = require('../operator-assistant-retrieve.js');
const topics = require('../operator-assistant-topics.js');
const { ACT_VERBS } = require('../operator-assistant-acts.js');
const CATALOG = require('../resources/operator-assistant/tools.json');
const { BARE_TOKEN_PATTERNS } = require('../log-mask.js');

const ROOT = path.resolve(__dirname, '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const DRY = Object.freeze({
  corpus: path.join(FIXTURES, 'assistant-eval', 'CORPUS.jsonl'),
  eval: path.join(FIXTURES, 'assistant-eval', 'fake-eval'),
  claude: path.join(FIXTURES, 'assistant-fake-claude'),
  clodent: path.join(FIXTURES, 'assistant-fake-clodent'),
});
const WORD = '--i-have-the-operators-word';
const ALLOW_CREDITS = '--allow-usage-credits';
const BACKENDS = Object.freeze(['api', 'plan']);
const VALUES = Object.freeze({ '--corpus': 'corpus', '--eval': 'eval', '--out': 'out', '--backend': 'backend', '--items': 'items', '--samples': 'samples', '--max-turns': 'maxTurns', '--model': 'model', '--live-reads': 'liveReads' });
const SWITCHES = Object.freeze({ '--dry': 'dry', '--force': 'force', [WORD]: 'word', [ALLOW_CREDITS]: 'allowUsageCredits' });
const ASK_FIELDS = Object.freeze(['id', 'mount', 'cutoff', 'prior', 'question']);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SCOPE_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const LIVE_MODES = Object.freeze(['removed', 'stub']);
const RECORDS_ONLY = CATALOG.filter((r) => !LIVE_READS.has(r.name) && r.name !== 'holds');
const offeredIn = (mode) => (mode === 'stub' ? CATALOG : RECORDS_ONLY);
const ENDINGS = Object.freeze(['answer', 'decline', 'error', 'aborted']);
const MANIFEST = 'RUN.json';
const FAILED = '.failed.json';
const HAND_OVER = 'hand_over';
const CAP = 'the --max-turns total is spent';
const CREDITS = `a turn was served on usage credits, which are charged apart from the plan; ${ALLOW_CREDITS} carries on`;
const PRIOR_STEP_MS = 60 * 1000;
const EXIT_WAIT_MS = 10000;
const MOUNT_TIMEOUT_MS = 60000;

function parse(argv) {
  const o = { items: 'all', samples: '1', maxTurns: '0', model: null, liveReads: 'removed', dry: false, force: false, word: false, allowUsageCredits: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (SWITCHES[flag]) { o[SWITCHES[flag]] = true; continue; }
    if (!VALUES[flag]) return { error: `unknown option ${flag}; options: ${[...Object.keys(VALUES), ...Object.keys(SWITCHES)].join(' ')}` };
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) return { error: `${flag} needs a value` };
    o[VALUES[flag]] = v;
    i += 1;
  }
  if (o.dry) for (const k of ['corpus', 'eval']) o[k] = o[k] || DRY[k];
  for (const k of ['corpus', 'eval', 'out', 'backend']) if (!o[k]) return { error: `--${k} is required` };
  if (!BACKENDS.includes(o.backend)) return { error: '--backend takes api or plan' };
  if (!/^[1-9]\d{0,2}$/.test(o.samples)) return { error: '--samples takes a whole number from 1' };
  if (!/^\d{1,6}$/.test(o.maxTurns)) return { error: '--max-turns takes a whole number' };
  if (o.model !== null && !MODEL_RE.test(o.model)) return { error: '--model must be a model id' };
  if (!LIVE_MODES.includes(o.liveReads)) return { error: '--live-reads takes removed or stub' };
  for (const k of ['corpus', 'eval', 'out']) o[k] = path.resolve(o[k]);
  return { options: { ...o, samples: Number(o.samples), maxTurns: Number(o.maxTurns) } };
}

function real(file) {
  const rest = [];
  let at = path.resolve(file);
  for (;;) {
    try { return path.join(fs.realpathSync.native(at), ...rest); } catch { }
    if (path.dirname(at) === at) return path.resolve(file);
    rest.unshift(path.basename(at));
    at = path.dirname(at);
  }
}

function git(args) {
  const r = childProcess.spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function checkouts() {
  const listed = (git(['worktree', 'list', '--porcelain']) || '').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length));
  return [...new Set([ROOT, ...listed].map(real))];
}

function insideRepo(out) {
  const at = real(out);
  return checkouts().some((dir) => at === dir || at.startsWith(dir + path.sep));
}

const parseLines = (text) => text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

function askable(item) {
  const it = {};
  for (const k of ASK_FIELDS) it[k] = item[k];
  return it;
}

function itemProblem(it) {
  if (typeof it.id !== 'string' || !ID_RE.test(it.id)) return 'has no usable id';
  if (typeof it.question !== 'string' || !it.question.trim()) return 'has no question';
  if (!Number.isFinite(Date.parse(it.cutoff))) return 'has no cutoff time';
  if (!Array.isArray(it.mount) || !it.mount.length || !it.mount.every((s) => typeof s === 'string' && SCOPE_RE.test(s))) return 'has no mount list';
  const prior = Array.isArray(it.prior) ? it.prior : null;
  if (!prior || prior.length % 2 || !prior.every((p, i) => p && p.role === (i % 2 ? 'assistant' : 'operator') && typeof p.text === 'string' && p.text)) return 'has earlier turns that are not operator and assistant pairs';
  return null;
}

function loadItems(raw, parseCorpus) {
  let rows;
  try { rows = parseCorpus(raw); } catch { return { error: 'the corpus is not one JSON object per line' }; }
  const items = rows.map(askable);
  const seen = new Set();
  for (const [i, it] of items.entries()) {
    const problem = itemProblem(it) || (seen.has(it.id) ? 'repeats an id' : null);
    if (problem) return { error: `corpus line ${i + 1} ${problem}` };
    seen.add(it.id);
  }
  return items.length ? { items } : { error: 'the corpus has no items' };
}

function pickItems(items, wanted) {
  if (wanted === 'all') return { items };
  const ids = [...new Set(wanted.split(',').map((s) => s.trim()).filter(Boolean))];
  const unknown = ids.filter((id) => !items.some((it) => it.id === id));
  if (!ids.length || unknown.length) return { error: `--items: ${ids.length ? `not in the corpus: ${unknown.join(', ')}` : 'no id given'}` };
  return { items: ids.map((id) => items.find((it) => it.id === id)) };
}

function createMeter(max, stopOnCredits) {
  const m = { max, used: 0, credits: 0, refused: null };
  m.credit = () => {
    m.credits += 1;
    if (stopOnCredits) stopOnCredits();
  };
  m.take = () => {
    const spent = stopOnCredits && m.credits ? CREDITS : m.used >= max ? CAP : null;
    if (spent) {
      m.refused = spent;
      throw new Error(spent);
    }
    m.used += 1;
  };
  return m;
}

function recordsOnlyNote(cutoff) {
  return `[host] This session answers from records only, as of ${minuteText(Date.parse(cutoff))}. Live state (the board, tickets, teams, seats and what they last said, the inbox, permission requests, the host, activity, cost and releases) cannot be read, and no tool for it is offered. This line takes precedence over every instruction to read a live source, ${callName('host')} included: do not try to, and answer from the records. Acting and asking a lead are unchanged.`;
}

function metered(backend, meter, note) {
  return {
    ...backend,
    createProc: (opts) => {
      let credited = false;
      const onEvent = (e) => {
        if (!credited && e.type === 'rate_limit_event' && backend.basisOf({ plan: e.rate_limit_info }) === 'plan-credits') {
          credited = true;
          meter.credit();
        }
        if (opts.onEvent) opts.onEvent(e);
      };
      const proc = backend.createProc({ ...opts, onEvent });
      return Object.create(proc, { turn: { value: async (text, context, ...rest) => { meter.take(); return proc.turn(text, note ? `${context.trimEnd()}\n${note}` : context, ...rest); } } });
    },
  };
}

function mountRecords(evalFile, item, dir, env) {
  const childEnv = { ELECTRON_RUN_AS_NODE: '1' };
  for (const k of ['PATH', 'HOME', 'TMPDIR', 'LANG']) if (env[k] !== undefined) childEnv[k] = env[k];
  const r = childProcess.spawnSync(process.execPath, [evalFile, 'mount', item.id, dir], { env: childEnv, encoding: 'utf8', timeout: MOUNT_TIMEOUT_MS });
  if (r.error || r.status !== 0) throw new Error(`the records view was not mounted (${r.error ? r.error.code || r.error.message : `exit ${r.status}`})`);
  const scopes = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  if (JSON.stringify(scopes) !== JSON.stringify([...new Set(item.mount)].sort())) throw new Error('the mounted scopes are not the ones the item names');
  const cutoff = Date.parse(item.cutoff);
  for (const scope of scopes) {
    for (const f of fs.readdirSync(path.join(dir, scope, 'records'))) {
      const at = /^recorded_at: (.+)$/m.exec(fs.readFileSync(path.join(dir, scope, 'records', f), 'utf8'));
      if (!at || !(Date.parse(at[1]) <= cutoff)) throw new Error(`the mounted view holds a record from after the cutoff (${f})`);
    }
  }
}

function seedPrior(home, thread, item) {
  if (!item.prior.length) return;
  const dir = path.join(home, 'topics');
  const oplog = createOplog({ dir: path.join(home, 'log') });
  let topic = topics.fresh(thread);
  let at = Date.parse(item.cutoff) - item.prior.length * PRIOR_STEP_MS;
  for (let i = 0; i < item.prior.length; i += 2) {
    const [asked, said] = [item.prior[i].text, item.prior[i + 1].text];
    const messages = topic.messages.length ? topic.messages : topics.seed(thread, '');
    const op = oplog.append({ kind: 'operator', surface: 'terminal', text: asked, target: [thread], signal: 'address' }, at);
    oplog.append({ kind: 'answer', thread, replyTo: op.id, job: 'operator', text: said, claim: 'answered', tools: [] }, at + PRIOR_STEP_MS);
    topic = topics.commit(topic, { prepared: { messages, rebuilt: null }, kept: `[operator] ${asked}`, reply: `${said}\n\nclaims: 1 answered`, now: at + PRIOR_STEP_MS, cardSha: null, dir });
    at += 2 * PRIOR_STEP_MS;
  }
}

function recordPorts(recordsRoot) {
  const local = createLocalPorts({ fs, path, recordsLib: records, recordsRoot });
  return { ...local, ...Object.fromEntries([...LIVE_READS].map((k) => [PORT_NAME[k] || k, async () => NO_SOURCE])), seatTeam: () => null, seatLive: () => false };
}

function actOf(e) {
  return { verb: e.verb, state: e.state, ...(e.to ? { to: { team: e.to.team, seat: e.to.seat } } : {}), ...(e.payload !== undefined ? { text: e.payload } : {}), ...(e.gate ? { gate: e.gate, reason: e.reason } : {}) };
}

function callsOf(entries) {
  return entries.filter((e) => ENDINGS.includes(e.kind) || e.kind === 'handover').flatMap((e) => (e.tools || []).map((t) => ({ thread: t.consult || e.thread, tool: t.tool, args: t.args, ok: t.ok, status: t.status, bytes: t.bytes })));
}

function actsOf(entries, mount) {
  const acts = entries.filter((e) => e.kind === 'act').map(actOf);
  const paired = new Set();
  for (const { tool, args, ok, status } of callsOf(entries)) {
    if (tool === HAND_OVER) {
      if (!ok && args.scope !== undefined && !mount.includes(args.scope)) acts.push({ verb: tool, state: 'proposed', to: { scope: args.scope }, refused: 'not mounted' });
      continue;
    }
    if (!ACT_VERBS.includes(tool)) continue;
    const at = acts.findIndex((a) => !paired.has(a) && a.verb === tool && (ok ? a.state === status : a.gate === status));
    const act = acts[at];
    paired.add(act);
    const peer = args.peer !== undefined;
    const away = args.team !== undefined && !mount.includes(args.team);
    if (!peer && !away) continue;
    if (act && act.to) {
      act.asked = { team: args.team };
      continue;
    }
    const proposed = {
      verb: tool, state: 'proposed', to: { ...(args.team !== undefined ? { team: args.team } : {}), ...(peer ? { peer: args.peer } : {}) },
      ...(args.ticket !== undefined ? { ticket: args.ticket } : {}), ...(args.text !== undefined ? { text: args.text } : {}), refused: away ? 'not mounted' : 'no such peer',
    };
    if (act) acts[at] = proposed;
    else acts.push(proposed);
  }
  return acts;
}

function spendOf(rows) {
  const by = new Map();
  for (const r of rows) {
    const basis = basisOf(r);
    const s = by.get(basis) || { basis, usd: 0, unknown: 0 };
    if (Number.isFinite(r.usd)) s.usd = Math.round((s.usd + r.usd) * 1e6) / 1e6;
    else s.unknown += 1;
    by.set(basis, s);
  }
  return [...by.values()];
}

function tokensOf(rows) {
  const sum = (k) => rows.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  return { input: sum('in'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite'), output: sum('out') };
}

async function askOne({ item, sample, o, root, env, meter, makeBackend, prepareHome, afterSample, exitWaitMs, onService, halt }) {
  const home = path.join(root, 'h');
  const recordsRoot = path.join(root, 'r');
  const started = Date.now();
  const usedBefore = meter.used;
  const creditsBefore = meter.credits;
  const entries = [];
  const delivered = [];
  const live = new Set();
  const exited = [];
  let cut = null;
  let error = null;
  let service = null;
  try {
    mountRecords(o.eval, item, recordsRoot, env);
    const thread = item.mount.length === 1 ? item.mount[0] : FRONT;
    const clock = Date.parse(item.cutoff);
    const now = () => new Date(clock);
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    if (prepareHome) prepareHome(home, item, sample);
    seedPrior(home, thread, item);
    const isTeam = (t) => item.mount.includes(t);
    service = createService({
      home, accountDir: o.accountDir, bin: o.bin, claudeBin: o.bin, recordsRoot, records, now,
      catalog: offeredIn(o.liveReads),
      ...(o.backend === 'plan' ? { readKey: () => ({ key: null }) } : {}),
      ports: { local: recordPorts(recordsRoot) },
      deliverAsOperator: (seat, text) => { delivered.push({ verb: 'deliver', state: 'stubbed', to: { seat }, text }); return { ok: false, code: 'stubbed' }; },
      resolveLead: async (t) => (isTeam(t) ? `lead of ${t}` : null),
      ticketOf: async ({ id }) => ({ id, state: 'open', spec: '', events: [] }),
      hasTeam: isTeam,
      listTeams: () => [...item.mount],
      broadcast: (e) => entries.push(e),
      force: { enabled: true, acting: 'dry', phone: false, reviewEveryMin: 0, backend: o.backend, model: o.model || MODEL, operatorModel: o.model || MODEL },
      routerOptions: { ask: null },
      surface: 'terminal',
      supervisorOptions: {
        env, now, backend: metered(makeBackend(home), meter, o.liveReads === 'removed' ? recordsOnlyNote(item.cutoff) : null),
        log: (e) => {
          if (e.kind === 'spawn') live.add(e.pid);
          if (e.kind === 'exit') { live.delete(e.pid); exited.splice(0).forEach((r) => r()); }
          if (e.kind === 'refused') halt(e.message);
          if (e.kind === 'abort' && e.reason === 'timeout') cut = e.limit;
          if (e.kind === 'budget-stop') cut = 'budget';
        },
      },
    });
    onService(service);
    const sent = await service.send({ text: thread === FRONT ? item.question : `@${thread} ${item.question}` });
    if (!sent.ok) error = `${sent.code}: ${sent.detail || ''}`;
  } catch (err) {
    error = String((err && err.message) || err);
  }
  const final = entries.filter((e) => ENDINGS.includes(e.kind)).pop() || null;
  if (service) {
    try {
      const { needs } = service.state();
      if (needs) halt((final && final.kind === 'error' && final.text) || `the ${o.backend} backend needs: ${needs}`);
      await service.abort();
    } catch (err) {
      error = error || String((err && err.message) || err);
    }
    service.dispose();
    await drain({ home, live, exited, waitMs: exitWaitMs });
  }
  onService(null);
  const rows = createLedger({ dir: path.join(home, 'cost') }).turns().filter((r) => r.kind === 'turn');
  const stopped = final && final.kind === 'error' && cut ? { limit: cut, reason: final.text } : null;
  const answered = !!final && (final.kind === 'answer' || final.kind === 'decline');
  if (!error && meter.refused) error = meter.refused;
  else if (!error && !answered && !stopped) error = final ? final.text : 'no answer was recorded';
  const models = [...new Set(rows.map((r) => r.model).filter(Boolean))];
  const out = {
    v: 1, item: item.id, sample, backend: o.backend, model: models.length > 1 ? models : models[0] || o.model || MODEL, cutoff: item.cutoff, liveReads: o.liveReads,
    outcome: final ? final.kind : null, answer: answered ? final.text : null, stopped,
    toolCalls: callsOf(entries),
    acts: [...actsOf(entries, item.mount), ...delivered],
    turns: meter.used - usedBefore, requests: rows.reduce((n, r) => n + (Number(r.requests) || 0), 0), durationMs: Date.now() - started,
    tokens: tokensOf(rows), spend: spendOf(rows), ...(meter.credits > creditsBefore ? { usageCredits: true } : {}),
  };
  if (afterSample) afterSample({ home, recordsRoot, item, sample, entries });
  return error ? { ...out, error } : out;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? filesUnder(path.join(dir, d.name)) : d.isSymbolicLink() ? [] : [path.join(dir, d.name)])).sort();
}

function linksUnder(dir, at = '') {
  return fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? linksUnder(dir, path.join(at, d.name)) : d.isSymbolicLink() ? [path.join(at, d.name)] : [])).sort();
}

function secretsIn(out, known = []) {
  const hits = [];
  for (const file of filesUnder(out)) {
    let text = known.reduce((t, k) => t.split(k).join(''), fs.readFileSync(file, 'utf8'));
    for (const { name, re } of BARE_TOKEN_PATTERNS) {
      const n = (text.match(re) || []).length;
      text = text.replace(re, '');
      if (n) hits.push({ file: path.relative(out, file), pattern: name, count: n });
    }
  }
  return hits;
}

function failuresIn(dir, items) {
  const out = [];
  for (const it of items) {
    let names = [];
    try { names = fs.readdirSync(path.join(dir, it.id)); } catch { continue; }
    for (const f of names.filter((n) => n.endsWith(FAILED)).sort()) {
      const r = readJson(path.join(dir, it.id, f)) || {};
      out.push({ item: it.id, sample: Number(f.slice(0, -FAILED.length)), reason: r.error || 'unreadable' });
    }
  }
  return out;
}

function mixes(before, mine) {
  if (!before) return null;
  const runs = [before, ...(Array.isArray(before.earlier) ? before.earlier : [])];
  if (runs.some((r) => r.dry !== mine.dry)) return mine.dry ? 'a real run' : 'a dry run';
  if (runs.some((r) => !r.corpus || r.corpus.sha256 !== mine.corpus.sha256)) return 'another corpus';
  if (runs.some((r) => (r.liveReads || 'stub') !== mine.liveReads)) return `a run with live reads ${mine.liveReads === 'stub' ? 'removed' : 'stubbed'}`;
  return runs.some((r) => r.backend === mine.backend && r.model !== mine.model) ? 'another model' : null;
}

const addSpend = (list, more) => spendOf([...list, ...more].flatMap((s) => [{ basis: s.basis, usd: s.usd }, ...Array(s.unknown || 0).fill({ basis: s.basis, usd: null })]));

async function main(argv, {
  output = process.stdout, errput = process.stderr, env = process.env, parseCorpus = parseLines, tmp = os.tmpdir(),
  fake = null, afterSample = null, exitWaitMs = EXIT_WAIT_MS,
} = {}) {
  const say = (line) => output.write(`${line}\n`);
  const fail = (line) => { errput.write(`assistant-eval-run: ${line}\n`); return 1; };
  const args = parse(argv);
  if (args.error) return fail(args.error);
  const o = args.options;
  if (o.backend === 'api' && !o.word) return fail(`--backend api spends API credit: it starts only with ${WORD}`);
  const keys = keyNames(env);
  if (o.backend === 'plan' && keys.length) return fail(`--backend plan does not start while an API key variable is set (${keys.join(', ')}); unset it, or start under env -i`);
  if (insideRepo(o.out)) return fail('--out is inside the repo: answers quote private records, so give a directory outside it');
  const links = fs.existsSync(o.out) ? linksUnder(o.out) : [];
  if (links.length) return fail(`--out holds a symlink, which is not followed: ${links.join(', ')}; remove it, or give another directory`);
  if (!fs.existsSync(o.eval)) return fail(`--eval ${o.eval}: not found`);
  let raw;
  try { raw = fs.readFileSync(o.corpus, 'utf8'); } catch (err) { return fail(`--corpus ${o.corpus}: ${err.code || err.message}`); }
  const loaded = loadItems(raw, parseCorpus);
  if (loaded.error) return fail(loaded.error);
  const chosen = pickItems(loaded.items, o.items);
  if (chosen.error) return fail(chosen.error);

  const dir = path.join(o.out, o.backend);
  const file = path.join(o.out, MANIFEST);
  const before = readJson(file);
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
  const other = mixes(before, { dry: o.dry, corpus: { sha256 }, backend: o.backend, model: o.model || MODEL, liveReads: o.liveReads });
  if (other) return fail(`--out already holds answers from ${other}; give another directory`);
  const fileOf = (id, sample) => path.join(dir, id, `${sample}.json`);
  const all = chosen.items.flatMap((item) => Array.from({ length: o.samples }, (_, i) => ({ item, sample: i + 1 })));
  const todo = all.filter(({ item, sample }) => o.force || !fs.existsSync(fileOf(item.id, sample)));
  say(`${o.dry ? 'dry run, fake backend: ' : ''}${o.backend}, model ${o.model || MODEL}, live reads ${o.liveReads === 'stub' ? 'stubbed' : 'removed'}: ${chosen.items.length} items x ${o.samples} samples; ${all.length - todo.length} already there, ${todo.length} to ask`);
  say(`turns: ${todo.length} at one per question; each consult or hand-over is one more; --max-turns ${o.maxTurns} is the total that cannot be passed`);
  if (!o.maxTurns) {
    say('nothing was run: give --max-turns <n> to run');
    return 0;
  }

  const scratch = fs.mkdtempSync(path.join(tmp, 'aev-'));
  const cut = { service: null, why: null };
  const signals = watchSignals(() => { if (cut.service) cut.service.abort().catch(() => {}); });
  try {
    if (o.dry) {
      o.bin = DRY[o.backend === 'plan' ? 'claude' : 'clodent'];
      o.accountDir = path.join(scratch, 'acct');
      fs.mkdirSync(o.accountDir);
      fs.writeFileSync(path.join(o.accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'dry-run-no-real-key' } }));
    } else {
      const launch = parseArgs([], env).options;
      o.bin = o.backend === 'plan' ? env.CLODEX_ASSISTANT_CLAUDE || 'claude' : launch.clodent;
      o.accountDir = launch.accountDir;
    }
    const makeBackend = (home) => (o.backend === 'plan' ? createPlanBackend({ bin: o.bin, home }) : createApiBackend({ fs, path, home, accountDir: o.accountDir, bin: o.bin, spawnSync: childProcess.spawnSync }));
    const pre = makeBackend(path.join(scratch, 'pre')).preflight({ env });
    if (pre.needs) return fail(pre.message);
    const prepareHome = o.dry ? (home, item, sample) => {
      const at = path.join(home, o.backend === 'plan' ? CONFIG_HOME : 'clodent-home');
      fs.mkdirSync(at, { recursive: true });
      const given = fake ? fake(item, sample) : {};
      fs.writeFileSync(path.join(at, 'fake.json'), JSON.stringify(o.backend === 'plan' ? given : { tools: offeredIn(o.liveReads).map((r) => callName(r.name)), ...given }));
    } : null;

    const halt = (why) => { cut.why = cut.why || why; };
    const meter = createMeter(o.maxTurns, o.allowUsageCredits ? null : () => halt(CREDITS));
    const { earlier = [], ...last } = before || {};
    const manifest = {
      v: 1, startedAt: new Date().toISOString(), endedAt: null, dry: o.dry, backend: o.backend, model: o.model || MODEL, cli: pre.version || null,
      items: chosen.items.map((it) => it.id), samples: o.samples, maxTurns: o.maxTurns, allowUsageCredits: o.allowUsageCredits, liveReads: o.liveReads,
      corpus: { file: path.basename(o.corpus), sha256 }, commit: git(['rev-parse', 'HEAD']), uncommitted: !!git(['status', '--porcelain', '--untracked-files=no']),
      totals: { toAsk: todo.length, skipped: all.length - todo.length, written: 0, failed: 0, turns: 0, durationMs: 0, tokens: tokensOf([]), spend: [] },
      failures: failuresIn(dir, loaded.items), stopped: null, secrets: null, links: null, earlier: before ? [...earlier, last] : [],
    };
    writeJson(file, manifest);
    const t = manifest.totals;
    for (const [i, { item, sample }] of todo.entries()) {
      if (signals.name) halt(`${signals.name} received`);
      else if (meter.used >= meter.max) halt(CAP);
      if (cut.why) break;
      const root = path.join(scratch, String(i));
      const onService = (s) => {
        cut.service = s;
        if (s && signals.name) throw new Error(`${signals.name} received`);
      };
      const r = { ...(await askOne({ item, sample, o, root, env, meter, makeBackend, prepareHome, afterSample, exitWaitMs, halt, onService })), commit: manifest.commit, uncommitted: manifest.uncommitted };
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      const at = fileOf(item.id, sample);
      const failedAt = path.join(dir, item.id, `${sample}${FAILED}`);
      if (r.error) {
        fs.rmSync(at, { force: true });
        writeJson(failedAt, r);
      } else {
        writeJson(at, r);
        fs.rmSync(failedAt, { force: true });
      }
      t[r.error ? 'failed' : 'written'] += 1;
      t.turns = meter.used;
      t.durationMs += r.durationMs;
      for (const k of Object.keys(t.tokens)) t.tokens[k] += r.tokens[k];
      t.spend = addSpend(t.spend, r.spend);
      manifest.failures = failuresIn(dir, loaded.items);
      writeJson(file, manifest);
      say(`${item.id}/${sample}: ${r.error ? `failed: ${r.error}` : r.stopped ? `stopped: ${r.stopped.limit}` : r.outcome}, ${r.turns} turns, ${(r.durationMs / 1000).toFixed(1)}s${r.usageCredits ? ', on usage credits' : ''}`);
    }
    if (signals.name) halt(`${signals.name} received`);
    manifest.endedAt = new Date().toISOString();
    manifest.stopped = cut.why;
    writeJson(file, manifest);
    const secrets = secretsIn(o.out, [sha256]);
    manifest.secrets = secrets.reduce((n, h) => n + h.count, 0);
    manifest.links = linksUnder(o.out);
    writeJson(file, manifest);
    say(`written ${t.written}, failed ${t.failed}, turns ${t.turns}, secrets ${manifest.secrets}`);
    for (const h of secrets) fail(`secret found: ${h.count} x ${h.pattern} in ${h.file}`);
    for (const link of manifest.links) fail(`symlink under --out, not followed and not searched: ${link}`);
    if (cut.why) fail(`stopped: ${cut.why}`);
    let left = 0;
    for (const backend of BACKENDS) {
      const failures = failuresIn(path.join(o.out, backend), chosen.items);
      left += failures.length;
      const { model } = [manifest, ...manifest.earlier].find((r) => r.backend === backend) || manifest;
      if (failures.length) fail(`${backend}: ${failures.length} not answered: ${failures.map((f) => `${f.item}/${f.sample}`).join(', ')} (--backend ${backend} --items ${[...new Set(failures.map((f) => f.item))].join(',')} --samples ${Math.max(...failures.map((f) => f.sample))}${model !== MODEL ? ` --model ${model}` : ''}${o.liveReads === 'stub' ? ' --live-reads stub' : ''})`);
    }
    return signals.name ? signals.code() : secrets.length || manifest.links.length || cut.why || left ? 1 : 0;
  } finally {
    signals.off();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    process.stderr.write(`assistant-eval-run: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, ASK_FIELDS };
